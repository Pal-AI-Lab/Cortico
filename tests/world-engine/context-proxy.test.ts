/**
 * ContextEngineProxy ↔ 引擎子进程的集成测试:真的 fork 子进程(fixtures 里的 probe World),
 * 探针的每个应答都带着它落在哪个实例上、读到了什么。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import type { EventEnvelope, ToolCallContext, ToolOutcome, WorldStreamSocket } from '../../src/core/types.ts';
import { nullLogger } from '../../src/core/util.ts';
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
  return { proxy, cfg, secrets, persisted, restarts: () => restarts, call };
}

/** 面板推送连接的这一头:记下收到的帧和有没有被关。 */
function fakeSocket() {
  const sent: string[] = [];
  const onMessage: Array<(text: string) => void> = [];
  const onClose: Array<() => void> = [];
  let open = true;
  const socket: WorldStreamSocket = {
    send: (data) => { sent.push(data); },
    close: () => {
      if (!open) return;
      open = false;
      for (const cb of onClose) cb();
    },
    onMessage: (cb) => { onMessage.push(cb); },
    onClose: (cb) => { onClose.push(cb); },
    get open() {
      return open;
    },
  };
  return { socket, sent, say: (text: string) => { for (const cb of onMessage) cb(text); } };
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

  it('面板推送连接:启动前接在主进程实例上,启动时被关掉;启动后的连接两个方向都经子进程', async () => {
    const s = setup();
    const early = fakeSocket();
    s.proxy.webUi('en').stream!('chat', early.socket);
    early.say('hi');
    expect(early.sent).toEqual(['idle:en:hi']);

    await s.proxy.start(new FakeHost());
    stop = () => s.proxy.stop();
    expect(early.socket.open).toBe(false);

    const live = fakeSocket();
    s.proxy.webUi('ja').stream!('chat', live.socket);
    live.say('hi');
    await vi.waitFor(() => expect(live.sent).toEqual(['started:ja:hi']));

    // 主进程刚改的配置,紧接着的一帧就读得到(不等每秒一次的采样)
    s.cfg.greeting = 'changed';
    live.say('greeting?');
    await vi.waitFor(() => expect(live.sent).toEqual(['started:ja:hi', 'changed']));

    const unknown = fakeSocket();
    s.proxy.webUi('ja').stream!('nope', unknown.socket);
    await vi.waitFor(() => expect(unknown.socket.open).toBe(false));

    await s.proxy.stop();
    expect(live.socket.open).toBe(false);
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

  it('子进程不在时工具回失败回执,不抛错', async () => {
    const { proxy, call } = await started();
    await proxy.stop();
    const out = await call('probe_read') as ToolOutcome;
    expect(out.failed).toBe(true);
    expect(out.text).toContain('probe_read');
  });
});
