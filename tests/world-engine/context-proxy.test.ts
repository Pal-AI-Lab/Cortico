/**
 * ContextEngineProxy ↔ 引擎子进程的集成测试:真的 fork 子进程(fixtures 里的 probe World),
 * 探针的每个应答都带着它落在哪个实例上、读到了什么。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EventEnvelope, ToolCallContext, ToolOutcome } from '../../src/core/types.ts';
import { nullLogger } from '../../src/core/util.ts';
import { childExecArgv } from '../../src/extensions/runtime.ts';
import type { WorldContext } from '../../src/world.ts';
import { ContextEngineProxy } from '../../src/world-engine/context-proxy.ts';
import { FakeHost } from '../helpers/fake-host.ts';
import { createProbeWorld, PROBE_MIME, PROBE_SECRET, type ProbeSection } from '../fixtures/world-engine/probe-world.ts';

const ENTRY = fileURLToPath(new URL('../fixtures/world-engine/probe-child.ts', import.meta.url));
const toolCtx: ToolCallContext = { role: 'main', log: nullLogger() };

function setup() {
  const cfg: ProbeSection = { enabled: true, greeting: 'hi', count: 1 };
  const secrets: Record<string, string> = { [PROBE_SECRET]: 'k1' };
  const persisted: Array<Record<string, unknown>> = [];
  let restarts = 0;
  const ctx: WorldContext<ProbeSection> = {
    id: 'probe',
    cfg,
    timezone: 'Asia/Shanghai',
    botName: 'bot',
    botDir: '.',
    packageDir: '.',
    dataDir: '.',
    repoRoot: '.',
    secret: (name) => secrets[name] ?? '',
    storeSecret: (name, value) => { secrets[name] = value; },
    persist: (patch) => {
      persisted.push(patch as Record<string, unknown>);
      Object.assign(cfg, patch);
    },
    restart: async () => { restarts += 1; },
  };
  const proxy = new ContextEngineProxy({
    ctx, create: createProbeWorld, entry: ENTRY, label: 'Probe', secretNames: [PROBE_SECRET], acceptsMimes: [PROBE_MIME],
  });
  const call = async (name: string, callCtx: ToolCallContext = toolCtx): Promise<string | ToolOutcome> =>
    proxy.tools().find((t) => t.name === name)!.handler({}, callCtx);
  return { proxy, ctx, cfg, secrets, persisted, restarts: () => restarts, call };
}

describe('ContextEngineProxy', () => {
  let stop: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await stop?.();
    stop = null;
  });

  async function started() {
    const s = setup();
    await s.proxy.start(new FakeHost());
    stop = () => s.proxy.stop();
    return s;
  }

  it('没启动时声明、面板、存储和环境提示词变量都由主进程实例应答', async () => {
    const { proxy } = setup();
    const ui = proxy.webUi('en');
    expect(ui.lamps?.[0]).toMatchObject({ state: 'offline', hint: 'en' });
    expect(await ui.invoke!('p', 'state', [])).toBe('idle:state:en');
    expect(ui.storage![0].stat()).toBe('idle:en');
    expect(await ui.storage![0].clear()).toBe('cleared:idle:en');
    expect(await proxy.envPromptVars()).toEqual({ 'probe.where': 'idle' });
    expect(proxy.tools().map((t) => t.name)).toContain('probe_read');
  });

  it('启动后工具、面板、存储清除和环境提示词变量由子进程里的实例应答', async () => {
    const { proxy, call } = await started();
    expect(await call('probe_read')).toBe('started:hi:k1');
    const ui = proxy.webUi('en');
    expect(await ui.invoke!('p', 'state', [])).toBe('started:state:en');
    expect(await ui.storage![0].clear()).toBe('cleared:started:en');
    expect(await proxy.envPromptVars()).toEqual({ 'probe.where': 'started' });
  });

  it('创建之后、启动之前改了配置:启动后工具表和子进程里的实例对得上', async () => {
    const s = setup();
    expect(s.proxy.tools().map((t) => t.name)).not.toContain('probe_extra');
    s.cfg.greeting = 'extra-tool';
    await s.proxy.start(new FakeHost());
    stop = () => s.proxy.stop();
    const extra = s.proxy.tools().find((t) => t.name === 'probe_extra');
    expect(await extra?.handler({}, toolCtx)).toBe('started');
  });

  it('灯和存储占用读子进程报的状态,按请求的界面语言取', async () => {
    const { proxy } = await started();
    await vi.waitFor(() => {
      expect(proxy.webUi('ja').lamps?.[0]).toMatchObject({ state: 'online', hint: 'ja' });
    }, { timeout: 5000 });
    expect(proxy.webUi('ja').storage![0].stat()).toBe('started:ja');
  });

  it('主进程改了配置和密钥,下一次工具调用就读到', async () => {
    const { cfg, secrets, call } = await started();
    cfg.greeting = 'yo';
    secrets[PROBE_SECRET] = 'k2';
    expect(await call('probe_read')).toBe('started:yo:k2');
  });

  it('子进程写回配置:自己那份当场可见,补丁到达主进程的 persist', async () => {
    const { persisted, cfg, call } = await started();
    expect(await call('probe_persist')).toBe('2');
    await vi.waitFor(() => expect(persisted).toEqual([{ count: 2 }]));
    expect(cfg.count).toBe(2);
  });

  it('子进程存密钥:自己当场读到,值到达主进程的 storeSecret', async () => {
    const { secrets, call } = await started();
    expect(await call('probe_store_secret')).toBe('from-engine');
    await vi.waitFor(() => expect(secrets[PROBE_SECRET]).toBe('from-engine'));
  });

  it('主进程写配置、存密钥失败时记 error 日志,不成为未捕获异常,子进程继续应答', async () => {
    const s = setup();
    s.ctx.persist = () => { throw new Error('config.json is read-only'); };
    s.ctx.storeSecret = () => { throw new Error('.env is read-only'); };
    const host = new FakeHost();
    const errors: string[] = [];
    host.log.error = (_msg, data) => { errors.push(String((data as { err: unknown }).err)); };
    await s.proxy.start(host);
    stop = () => s.proxy.stop();
    await s.call('probe_persist');
    await s.call('probe_store_secret');
    await vi.waitFor(() => expect(errors).toEqual(['Error: config.json is read-only', 'Error: .env is read-only']));
    expect(await s.call('probe_read')).toContain('started');
  });

  it('子进程请求重启到达装配句柄的 restart', async () => {
    const { restarts, call } = await started();
    expect(await call('probe_restart')).toBe('asked');
    await vi.waitFor(() => expect(restarts()).toBe(1));
  });

  it('工具在子进程里抛的错原样抛出;读没声明给子进程的密钥名就是这样报错', async () => {
    const { call } = await started();
    await expect(call('probe_undeclared_secret')).rejects.toThrow('PROBE_OTHER');
  });

  it('模型事实读主进程宿主的现值;没声明的 MIME 不在其列', async () => {
    const { call } = await started();
    expect(await call('probe_facts')).toBe('test:false:128000');
  });

  it('工具执行期间交出的事件回到主进程这次调用的 queueExternalEvents', async () => {
    const { call } = await started();
    const queued: EventEnvelope[] = [];
    expect(await call('probe_queue', { ...toolCtx, queueExternalEvents: (events) => { queued.push(...events); } })).toBe('queued');
    expect(queued.map((e) => e.type)).toEqual(['probe.queued']);
  });

  it('一轮结束的通知到达子进程里的实例', async () => {
    const { proxy, call } = await started();
    proxy.onTurnEnded!();
    proxy.onTurnEnded!();
    expect(await call('probe_turns')).toBe('2');
  });

  it('子进程里 World 的 stop() 抛的错由代理的 stop() 抛出,子进程照样退出', async () => {
    const s = setup();
    s.cfg.greeting = 'stop-fails';
    await s.proxy.start(new FakeHost());
    await expect(s.proxy.stop()).rejects.toThrow('probe stop failed');
    await s.proxy.start(new FakeHost());
    stop = async () => { await s.proxy.stop().catch(() => {}); };
  });

  it('关机核验:停止后读子进程停止时给的结果,没启动过时读主进程实例', async () => {
    const s = setup();
    expect(s.proxy.shutdownVerification!('en')[0].detail).toBe('en:starts=0');
    await s.proxy.start(new FakeHost());
    await s.proxy.stop();
    expect(s.proxy.shutdownVerification!('en')[0].detail).toBe('en:starts=1');
  });

  it('关机时子进程已崩溃:核验抛错,不拿上一次停止或主进程实例的结果顶替', async () => {
    const s = setup();
    await s.proxy.start(new FakeHost());
    await s.proxy.stop();
    await s.proxy.start(new FakeHost());
    expect(await s.call('probe_crash')).toMatchObject({ failed: true });
    await s.proxy.stop();
    expect(() => s.proxy.shutdownVerification!('en')).toThrow('Probe');
  });

  it('停止到一半子进程出未捕获异常:停止照样做完,核验结果带回来', async () => {
    const s = setup();
    s.cfg.greeting = 'stop-throws';
    await s.proxy.start(new FakeHost());
    await s.proxy.stop();
    expect(s.proxy.shutdownVerification!('en')[0].detail).toBe('en:starts=1');
  });

  it('停止到一半主进程没了:子进程把停止做完再退出', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cortico-engine-'));
    const marker = join(dir, 'stopped');
    const child = fork(ENTRY, [], { execArgv: childExecArgv(), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    try {
      const { id, timezone, botName, botDir, packageDir, dataDir, repoRoot } = setup().ctx;
      const cfg = { enabled: true, greeting: `stop-log:${marker}`, count: 1 };
      child.send({ t: 'req', id: 1, req: { kind: 'init', init: { id, timezone, botName, botDir, packageDir, dataDir, repoRoot, cfg } } });
      await once(child, 'message');
      const pushed = new Promise<void>((resolve) => { child.on('message', (msg: { t: string }) => { if (msg.t === 'hreq') resolve(); }); });
      child.send({ t: 'req', id: 2, req: { kind: 'shutdown' } });
      await pushed;
      child.disconnect();
      await once(child, 'exit');
      expect(existsSync(marker)).toBe(true);
    } finally {
      child.kill('SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('未捕获异常后 World 停不下来:到期退出,代理换上新的子进程', async () => {
    const { cfg, call } = await started();
    const before = await call('probe_pid');
    cfg.greeting = 'stop-hangs';
    await call('probe_throw_later');
    // 停止已经卡住之后再改回来,换上的子进程才停得下来
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    cfg.greeting = 'hi';
    await vi.waitFor(async () => {
      const now = await call('probe_pid').catch(() => before);
      expect(typeof now).toBe('string');
      expect(now).not.toBe(before);
    }, { timeout: 25_000, interval: 500 });
  }, 30_000);

  // Windows 上没法只给一个子进程发 Ctrl+C;kill() 在那里是直接终止
  it.skipIf(process.platform === 'win32').each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('子进程收到 %s 照常运行,停止仍由关机请求发起', async (signal) => {
    const { proxy, call } = await started();
    process.kill(Number(await call('probe_pid')), signal);
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    await proxy.stop();
    expect(proxy.shutdownVerification!('en')[0].detail).toBe('en:starts=1');
  });

  it('子进程不在时工具回失败回执,不抛错', async () => {
    const { proxy, call } = await started();
    await proxy.stop();
    const out = await call('probe_read') as ToolOutcome;
    expect(out.failed).toBe(true);
    expect(out.text).toContain('probe_read');
  });
});
