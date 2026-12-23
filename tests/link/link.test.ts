/**
 * Cortico Link 端到端:真的 bot、真的 WebUI 服务与真的 WebSocket,模型用脚本。本体用 `runLinkBody` 在同一个进程里跑,
 * 经远程端口配对、连上;断线由测试手里的开关造成。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBot, type Bot } from '../../src/bot.ts';
import { loadDeployment } from '../../src/deploy.ts';
import type { EventEnvelope, OutputTap, RunPhase, ToolOutcome, World, WorldHost, WorldLifecycleEvent } from '../../src/core/types.ts';
import { nullLogger } from '../../src/core/util.ts';
import { runLinkBody, type LinkBody, type LinkBodyOptions } from '../../src/link/body.ts';
import type { LinkTransport } from '../../src/link/peer.ts';
import { LINK_PATH, LINK_VERSION } from '../../src/link/protocol.ts';
import { webSocketLink } from '../../src/link/transport-ws.ts';
import type { WorldContext, WorldDefinition, WorldSection } from '../../src/world.ts';
import { FakeLLM, makeCfg, makeFakePersona, textReply } from '../core/helpers.ts';

interface PhoneSection extends WorldSection { greeting: string }
const TEMPLATE = '手机在 {{phone.place}}。';

/** 一个用到全部接口的 World;`seen` 记下它收到的通知。 */
function phone() {
  const seen: { phases: RunPhase[]; settled: Array<[number[], string]>; output: string[]; starts: number; stops: number } =
    { phases: [], settled: [], output: [], starts: 0, stops: 0 };
  let host: WorldHost | null = null;
  let given: WorldContext<PhoneSection> | null = null;
  let extraTool = false;
  let label = '手机';
  let onStop: ((ctx: WorldContext<PhoneSection>, host: WorldHost) => void) | null = null;
  let release: (() => void) | null = null;
  const definition: WorldDefinition<PhoneSection> = {
    id: 'phone', get label() { return label; },
    defaults: () => ({ enabled: false, greeting: 'hi' }),
    configOptions: (kind) => (kind === 'phone.voice' ? [{ value: 'a', label: '甲' }] : []),
    describe: { tools: [], events: [] },
    create: (ctx: WorldContext<PhoneSection>): World => (given = ctx, {
      id: 'phone',
      envPromptVars: () => ({ 'phone.place': '客厅' }),
      tools: () => [
        { name: 'phone_echo', description: '', parameters: {}, tags: ['read'], handler: async (args) => ({ text: `${ctx.cfg.greeting} ${String(args.word)} ${ctx.secret('PHONE_KEY')}`, blobs: [{ bytes: new Uint8Array([1, 2, 3]), mime: 'image/png', fallbackText: '[图]' }] }) },
        { name: 'phone_wait', description: '', parameters: {}, tags: ['act'], interruptible: true, handler: async (_args, call) => {
          await new Promise<void>((done) => { release = done; call.signal?.addEventListener('abort', () => done()); });
          return call.signal?.aborted ? 'cancelled' : 'released';
        } },
        ...(extraTool ? [{ name: 'phone_extra', description: '', parameters: {}, tags: ['read' as const], handler: async () => 'extra' }] : []),
      ],
      webUi: (language) => ({
        label: language === 'en' ? 'Phone' : '手机',
        lamps: [{ label: 'battery', state: 'online', hint: `${language}` }],
        panels: [{ id: 'main', title: 'Main' }],
        invoke: async (panel, method, args) => ({ panel, method, args, language }),
        stream: (_panel, socket) => { socket.onMessage((text) => { socket.send(`echo:${text}`); }); },
        config: [{ id: 'phone', owner: 'world:phone', schema: { type: 'object', title: '手机', properties: { 'worlds.phone.voice': { type: 'string', title: '声音', 'x-options': 'phone.voice' } } } }],
        promptDocs: [{ key: 'worlds.phone.envPrompt', title: '环境', description: '', role: 'envPrompt', path: 'ENV_PROMPT.md' }],
        storage: [{ key: 'log', label: '记录', kind: 'memory', stat: () => '3 条', clear: () => '清了' }],
      }),
      outputTap: (): OutputTap => ({ silent: true, onEvent: (event) => { seen.output.push(event.type); } }),
      onRunPhase: (phase) => { seen.phases.push(phase); },
      onEventsSettled: (events, outcome) => { seen.settled.push([events.map((event) => event.cursor), outcome]); },
      start: async (lent) => { host = lent; seen.starts++; },
      stop: async () => { onStop?.(ctx, host!); host = null; seen.stops++; },
    }),
  };
  return {
    definition: definition as unknown as WorldDefinition<WorldSection>, seen,
    get host() { return host!; },
    get ctx() { return given!; },
    release: () => release?.(),
    addTool: () => { extraTool = true; },
    rename: (next: string) => { label = next; },
    whenStopping: (work: typeof onStop) => { onStop = work; },
  };
}

let dir: string;
let bot: Bot | null = null;
let bodies: LinkBody[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cortico-link-')); });
afterEach(async () => {
  await Promise.all(bodies.map((body) => body.stop()));
  bodies = [];
  await bot?.stop();
  bot = null;
  rmSync(dir, { recursive: true, force: true });
});

const freePort = async (): Promise<number> => {
  const { createServer } = await import('node:net');
  return new Promise((done) => { const server = createServer().listen(0, () => { const { port } = server.address() as { port: number }; server.close(() => done(port)); }); });
};

async function startBot(options: { port: number; lifecycle?: WorldLifecycleEvent[]; worlds?: WorldDefinition<WorldSection>[]; password?: string }) {
  const config = makeCfg({ worlds: {}, web: { port: 0, theme: 'mint', ...(options.password ? { password: options.password } : {}) }, link: { enabled: true, port: options.port, host: '127.0.0.1' } } as never);
  const loaded = loadDeployment({ defaults: () => config }, dir, dir);
  const llm = new FakeLLM();
  const persona = makeFakePersona([]);
  const lifecycle = options.lifecycle ?? [];
  persona.onWorldLifecycle = (event) => { lifecycle.push(event); };
  const app = createBot(loaded, { id: 'fixture', defaults: () => config, worlds: options.worlds ?? [], build: () => ({ persona, llm }) });
  bot = app;
  const { port } = await app.start();
  return { app, llm, lifecycle, local: `http://127.0.0.1:${port}`, remote: `http://127.0.0.1:${options.port}` };
}

const post = (url: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

async function pair(local: string, remote: string, app = 'coolink'): Promise<string> {
  const { code } = await (await post(`${local}/api/link/code`)).json() as { code: string };
  const res = await post(`${remote}/api/link/pair`, { code, app: { id: app, name: 'CooLink', version: '0.1.0' }, device: '测试机' });
  return (await res.json() as { token: string }).token;
}

/** 能被测试拔掉的连接。 */
function cable(port: number) {
  let plugged = true;
  let current: LinkTransport | null = null;
  const open = webSocketLink({ url: `ws://127.0.0.1:${port}${LINK_PATH}` });
  return {
    connect: async () => {
      if (!plugged) throw new Error('unplugged');
      current = await open();
      return current;
    },
    unplug: () => { plugged = false; current?.close('unplugged'); },
    plug: () => { plugged = true; },
  };
}

function attach(world: ReturnType<typeof phone>, token: string, line: { connect(): Promise<LinkTransport> }, extra: Partial<LinkBodyOptions> = {}): LinkBody {
  const body = runLinkBody({
    definition: world.definition, package: { name: 'cortico-world-phone', version: '1.0.0' }, token, appWorld: true,
    secrets: ['PHONE_KEY'], readFile: () => TEMPLATE, connect: line.connect, ...extra,
  });
  bodies.push(body);
  return body;
}

const instanceOf = (app: Bot): World => app.assembly.slots.find((slot) => slot.id === 'phone')!.instance;
const call = (app: Bot, name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<string | ToolOutcome> =>
  instanceOf(app).tools().find((tool) => tool.name === name)!.handler(args, { role: 'main', log: nullLogger(), ...(signal ? { signal } : {}) });
const spoken = (host: WorldHost, text: string, trigger?: 'interrupt' | 'flush'): Promise<EventEnvelope> =>
  host.pushEvent({ type: 'phone.message', source: 'ignored', ts: new Date().toISOString(), text }, trigger ? { trigger } : undefined);

describe('Cortico Link', () => {
  it('配对之后连上来的 App World 自动启用:工具、附件、页面、面板通道、环境提示词、存储与下拉选项都由本体应答', async () => {
    const port = await freePort();
    const { app, local, remote } = await startBot({ port });
    const world = phone();
    const body = attach(world, await pair(local, remote), cable(port));
    await vi.waitFor(() => expect(world.seen.starts).toBe(1));
    expect(body.state).toBe('online');
    expect(app.core.config).toMatchObject({ worlds: { phone: { enabled: true, greeting: 'hi' } } });

    const out = await call(app, 'phone_echo', { word: 'there' }) as ToolOutcome;
    expect(out.text).toBe('hi there ');
    expect(out.blobs).toEqual([{ bytes: new Uint8Array([1, 2, 3]), mime: 'image/png', fallbackText: '[图]' }]);

    const ui = instanceOf(app).webUi!('en');
    expect(ui.label).toBe('Phone');
    expect(await ui.invoke!('main', 'ping', [1])).toEqual({ panel: 'main', method: 'ping', args: [1], language: 'en' });
    await vi.waitFor(() => expect(instanceOf(app).webUi!('en').lamps).toMatchObject([{ state: 'online' }, { label: 'battery', hint: 'en' }]));
    expect(ui.storage![0]).toMatchObject({ key: 'log', label: '记录' });
    expect(await ui.storage![0]!.clear()).toBe('清了');
    expect(await (await fetch(`${local}/api/config/options/phone.voice`)).json()).toEqual({ options: [{ value: 'a', label: '甲' }] });

    const received: string[] = [];
    const socket = new WebSocket(`${local.replace('http', 'ws')}/ws/providers/world%3Aphone/panels/main`);
    socket.onmessage = ({ data }) => received.push(String(data));
    await new Promise((done) => { socket.onopen = done; });
    socket.send('hey');
    await vi.waitFor(() => expect(received).toEqual(['echo:hey']));
    socket.close();

    expect(JSON.stringify(app.core.session.records[0])).toContain('手机在 客厅。');
  });

  it('本体推的事件进主循环,离开队列时收到通知;它只读得到自己来源的事件;模型输出流与运行阶段送到本体', async () => {
    const port = await freePort();
    const { app, llm, local, remote } = await startBot({ port });
    const world = phone();
    attach(world, await pair(local, remote), cable(port));
    await vi.waitFor(() => expect(world.host).toBeTruthy());
    llm.fallback = () => textReply('好');
    const other = app.core.store.append({ type: 'other.note', source: 'other', origin: 'external', ts: new Date().toISOString(), text: '别人的' });

    const stored = await spoken(world.host, '手机上的话', 'flush');
    expect(stored).toMatchObject({ source: 'phone', text: '手机上的话' });
    await vi.waitFor(() => expect(JSON.stringify(llm.calls)).toContain('手机上的话'));
    await vi.waitFor(() => expect(world.seen.settled).toContainEqual([[stored.cursor], 'delivered']));
    // 输出流由 Persona 合并各 World 的接收器后交来,这里直接递给那个接收器
    await vi.waitFor(() => expect(instanceOf(app).outputTap!()).toBeTruthy());
    const tap = instanceOf(app).outputTap!()!;
    expect(tap.silent).toBe(true);
    tap.onEvent({ type: 'response.output_text.delta', delta: '好' } as never);
    await vi.waitFor(() => expect(world.seen.output).toEqual(['response.output_text.delta']));
    expect(world.seen.phases.map((phase) => phase.state)).toContain('model');

    expect(await world.host.storeAsync!.get(other.cursor)).toBeUndefined();
    expect((await world.host.storeAsync!.range({})).map((event) => event.cursor)).toEqual([stored.cursor]);
    expect(() => world.host.store.latestCursor()).toThrow();
  });

  it('断线时:在等的工具调用回失败回执,之后的调用不等;事件攒着,连回来按原序补发、不打断,Persona 听到断开和恢复', async () => {
    const port = await freePort();
    const lifecycle: WorldLifecycleEvent[] = [];
    const { app, local, remote } = await startBot({ port, lifecycle });
    const world = phone();
    const line = cable(port);
    const body = attach(world, await pair(local, remote), line);
    await vi.waitFor(() => expect(world.host).toBeTruthy());
    app.core.bus.setPaused(true);

    const waiting = call(app, 'phone_wait');
    await new Promise((done) => setTimeout(done, 50));
    line.unplug();
    expect(await waiting).toMatchObject({ failed: true, text: expect.stringContaining('不确定') });
    expect(await call(app, 'phone_echo', { word: 'x' })).toMatchObject({ failed: true, text: expect.stringContaining('没有执行') });
    expect(instanceOf(app).tools().map((tool) => tool.name)).toEqual(['phone_echo', 'phone_wait']);

    const pushed = [spoken(world.host, '一', 'interrupt'), spoken(world.host, '二', 'interrupt')];
    await vi.waitFor(() => expect(lifecycle.at(-1)).toMatchObject({ kind: 'disconnected', id: 'phone' }), { timeout: 8000 });
    line.plug();
    body.retry();
    const [one, two] = await Promise.all(pushed);
    expect(two!.cursor).toBe(one!.cursor + 1);
    await vi.waitFor(() => expect(lifecycle.at(-1)).toEqual({ kind: 'reconnected', id: 'phone', label: '手机', replayed: 2, dropped: 0 }));
    expect(world.seen.starts).toBe(1);
    expect((await call(app, 'phone_echo', { word: 'back' }) as ToolOutcome).text).toBe('hi back ');
  }, 20_000);

  it('Core 重启后本体自己连回来,World 不重启,没得到回执的事件补上;离线期间 Core 照存下的声明列出它', async () => {
    const port = await freePort();
    const first = await startBot({ port });
    const world = phone();
    attach(world, await pair(first.local, first.remote), cable(port));
    await vi.waitFor(() => expect(world.host).toBeTruthy());
    await first.app.stop();
    bot = null;
    const pending = spoken(world.host, '重启期间说的');

    const lifecycle: WorldLifecycleEvent[] = [];
    const second = await startBot({ port, lifecycle });
    expect(second.app.assembly.definitions.map((definition) => definition.id)).toContain('phone');
    expect(await pending).toMatchObject({ text: '重启期间说的' });
    await vi.waitFor(() => expect(JSON.stringify(second.app.core.session.records[0])).toContain('手机在 客厅。'));
    expect(lifecycle).toEqual([]);
    expect(world.seen.starts).toBe(1);
    expect(world.seen.stops).toBe(0);
  }, 40_000);

  it('配置和密钥在 Core 改了随即到本体;本体写回的到 Core 的配置文件;工具表变了,重建前缀后就到模型', async () => {
    const port = await freePort();
    const { app, local, remote } = await startBot({ port });
    const world = phone();
    attach(world, await pair(local, remote), cable(port), { coreUrl: () => remote });
    await vi.waitFor(() => expect(world.host).toBeTruthy());
    (app.core.config as unknown as { worlds: { phone: PhoneSection } }).worlds.phone.greeting = 'yo';
    Object.assign(app.core.config, { language: 'ja', displayName: '改名了' });
    expect((await call(app, 'phone_echo', { word: '1' }) as ToolOutcome).text).toBe('yo 1 ');
    expect(world.host.language!()).toBe('ja');
    // 经接口改的和暂停当场就到,不等每秒一次的比对
    const startedAt = Date.now();
    await post(`${local}/api/config`, { group: 'core', values: { displayName: '又改名了' } });
    await post(`${local}/api/run/pause`);
    await vi.waitFor(() => expect([world.host.paused!(), world.ctx.botName]).toEqual([true, '又改名了']), { interval: 10 });
    expect(Date.now() - startedAt).toBeLessThan(500);
    const { url, headers } = world.host.coreApi!()!;
    expect(url).toBe(remote);
    expect(await (await fetch(`${url}/api/status`, { headers })).json()).toMatchObject({ displayName: '又改名了' });
    world.addTool();
    await world.host.refreshPrefix!();
    expect(instanceOf(app).tools().map((tool) => tool.name)).toContain('phone_extra');
    expect(await call(app, 'phone_extra')).toMatchObject({ text: 'extra' });
  });

  it('interruptible 的调用被打断时本体的 signal 触发,拿到它已完成部分的回执', async () => {
    const port = await freePort();
    const { app, local, remote } = await startBot({ port });
    const world = phone();
    attach(world, await pair(local, remote), cable(port));
    await vi.waitFor(() => expect(world.host).toBeTruthy());
    const control = new AbortController();
    const waiting = call(app, 'phone_wait', {}, control.signal);
    setTimeout(() => control.abort(), 50);
    expect(await waiting).toMatchObject({ text: 'cancelled' });
  });

  it('停用时本体的 World 停下、连接留着,启用后再起;移除设备后它的 World 拿掉,token 失效', async () => {
    const port = await freePort();
    const { app, local, remote } = await startBot({ port });
    const world = phone();
    const token = await pair(local, remote);
    const states: string[] = [];
    attach(world, token, cable(port), { onState: (state, detail) => states.push(detail?.code ?? state) });
    await vi.waitFor(() => expect(world.host).toBeTruthy());
    await app.assembly.deactivate('phone');
    expect(world.seen).toMatchObject({ starts: 1, stops: 1 });
    await app.assembly.activate('phone');
    expect(world.seen.starts).toBe(2);

    const { hubs } = await (await fetch(`${local}/api/link`)).json() as { hubs: Array<{ id: string; worlds: string[]; connected: boolean; device: string }> };
    expect(hubs).toMatchObject([{ worlds: ['phone'], connected: true, device: '测试机' }]);
    expect((await post(`${local}/api/link/hubs/${hubs[0]!.id}/remove`)).status).toBe(200);
    expect(app.assembly.definitions.map((definition) => definition.id)).not.toContain('phone');
    await vi.waitFor(() => expect(states.at(-1)).toBe('token'));
    expect((await fetch(`${remote}/api/status`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  it('没配对、版本不同、World 已被占用时说明原因后拒绝', async () => {
    const port = await freePort();
    const taken: WorldDefinition<WorldSection> = { id: 'phone', label: '本机的', defaults: () => ({ enabled: false }), create: () => ({ id: 'phone', envPromptVars: () => null, tools: () => [], start: async () => {}, stop: async () => {} }) };
    const { local, remote } = await startBot({ port, worlds: [taken] });
    const token = await pair(local, remote);
    const verdict = (options: Partial<LinkBodyOptions>) => new Promise((done) => {
      attach(phone(), token, cable(port), { ...options, onState: (state, detail) => { if (state === 'rejected') done(detail?.code); } });
    });
    expect(await verdict({ token: 'nope' })).toBe('token');
    expect(await verdict({})).toBe('world-taken');
    const socket = new WebSocket(`ws://127.0.0.1:${port}${LINK_PATH}`);
    const reply = new Promise((done) => { socket.onmessage = ({ data }) => done(JSON.parse(String(data))); });
    await new Promise((done) => { socket.onopen = done; });
    socket.send(JSON.stringify({ t: 'hello', link: '0.9', token, world: 'x', instance: 'i', decl: { hash: '' } }));
    expect(await reply).toMatchObject({ t: 'reject', code: 'version', message: expect.stringContaining(LINK_VERSION) });
  });
});

describe('远程端口', () => {
  it('除了 info 和 pair 都要 token;带 token 时允许别的来源的页面;本机端口照旧不用', async () => {
    const port = await freePort();
    const { local, remote } = await startBot({ port });
    expect(await (await fetch(`${remote}/api/link/info`)).json()).toMatchObject({ link: LINK_VERSION, pairing: false });
    expect((await fetch(`${remote}/api/status`)).status).toBe(401);
    expect((await fetch(`${local}/api/status`)).status).toBe(200);
    const token = await pair(local, remote);
    const origin = 'https://localhost';
    const preflight = await fetch(`${remote}/api/status`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
    expect(preflight.status).toBe(204);
    const res = await fetch(`${remote}/api/status`, { headers: { origin, authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect((await post(`${remote}/api/run/pause`, {}, { origin, authorization: `Bearer ${token}` })).status).toBe(200);
    expect((await post(`${remote}/api/run/pause`, {}, { origin })).status).toBe(403);
    // 手机 App 的页面有自己的来源:不用凭据的几条照样放行,别的仍要 token
    const app = 'http://coolink.localhost';
    expect((await fetch(`${remote}/api/link/info`, { headers: { origin: app } })).headers.get('access-control-allow-origin')).toBe('*');
    for (const path of ['pair', 'prove']) {
      const answer = await post(`${remote}/api/link/${path}`, { code: '0', hub: 'x', nonce: 'y' }, { origin: app });
      expect(answer.headers.get('access-control-allow-origin')).toBe('*');
      expect(await answer.text()).not.toContain('跨站');
    }
    const socket = new WebSocket(`${remote.replace('http', 'ws')}/ws/sessions`, ['cortico', `token.${token}`]);
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
    expect(socket.protocol).toBe('cortico');
    socket.close();
  });

  it('配对码用一次作废,输错五次作废;没打开时不发码', async () => {
    const port = await freePort();
    const { local, remote, app } = await startBot({ port });
    const body = (code: string) => ({ code, app: { id: 'a', name: 'A', version: '1' }, device: 'd' });
    const { code } = await (await post(`${local}/api/link/code`)).json() as { code: string };
    expect((await post(`${remote}/api/link/pair`, body(code))).status).toBe(200);
    expect((await post(`${remote}/api/link/pair`, body(code))).status).toBe(403);
    const { code: second } = await (await post(`${local}/api/link/code`)).json() as { code: string };
    const wrong = second === '000000' ? '111111' : '000000';
    expect((await post(`${remote}/api/link/pair`, body(wrong))).status).toBe(403);
    expect((await post(`${remote}/api/link/pair`, body(second))).status).toBe(429);
    await post(`${local}/api/link/settings`, { enabled: false });
    expect((await post(`${local}/api/link/code`)).status).toBe(409);
    await expect(fetch(`${remote}/api/link/info`)).rejects.toThrow();
    expect(JSON.parse(readFileSync(join(app.core.config ? dir : dir, 'config.json'), 'utf8'))).toMatchObject({ link: { enabled: false } });
  });
});

it('本体自己退出时,World 停下途中写回的配置和推的事件都送到;下次启动换了声明(改过名)接上来不算重启,不告诉 Persona', async () => {
  const port = await freePort();
  const first = await startBot({ port });
  const connectTo = (local: string) => webSocketLink({ url: `${local.replace('http', 'ws')}${LINK_PATH}` });
  const world = phone();
  world.whenStopping((ctx, host) => {
    ctx.persist({ greeting: '再见' });
    void spoken(host, '临走说的');
  });
  const body = attach(world, '', { connect: connectTo(first.local) });
  await vi.waitFor(() => expect(world.host).toBeTruthy());
  await body.stop();
  expect(first.app.core.config).toMatchObject({ worlds: { phone: { greeting: '再见' } } });
  expect(first.app.core.store.range({ source: 'phone' }).map((event) => event.text)).toEqual(['临走说的']);
  await first.app.stop();
  bot = null;

  const lifecycle: WorldLifecycleEvent[] = [];
  const second = await startBot({ port, lifecycle });
  const again = phone();
  again.rename('新手机');
  attach(again, '', { connect: connectTo(second.local) });
  await vi.waitFor(() => expect(again.seen.starts).toBe(1));
  expect(second.app.assembly.labelOf('phone')).toBe('新手机');
  expect(lifecycle).toEqual([]);
  // 同机的本体连着时只有 World 自己的灯,断开了才说
  const lamps = () => instanceOf(second.app).webUi!('zh').lamps!.map((lamp) => lamp.label);
  await vi.waitFor(() => expect(lamps()).toEqual(['battery']));
  await bodies.at(-1)!.stop();
  await vi.waitFor(() => expect(instanceOf(second.app).webUi!('zh').lamps).toMatchObject([{ label: '连接', state: 'offline', hint: expect.stringContaining('本机') }]));
}, 30_000);

it('手机重装后重新配对:原来那台没连着时 World 归到新的一台;原来的再连上来、别的 App、还连着时都拿不走', async () => {
  const port = await freePort();
  const { app, local, remote } = await startBot({ port });
  const refusal = (token: string): Promise<string | undefined> => new Promise((done) => {
    attach(phone(), token, cable(port), { onState: (state, detail) => { if (state === 'rejected') done(detail?.code); } });
  });
  const holder = async (): Promise<string[]> => (await (await fetch(`${local}/api/link`)).json() as { hubs: Array<{ worlds: string[] }> }).hubs.map((hub) => hub.worlds.join());
  const oldToken = await pair(local, remote);
  const first = attach(phone(), oldToken, cable(port));
  await vi.waitFor(() => expect(app.assembly.slots.find((slot) => slot.id === 'phone')?.mounted).toBe(true));

  const newToken = await pair(local, remote);
  expect(await refusal(newToken)).toBe('world-taken');
  await first.stop();
  expect(await refusal(await pair(local, remote, 'other-app'))).toBe('world-taken');

  const again = phone();
  const second = attach(again, newToken, cable(port));
  await vi.waitFor(() => expect(again.host).toBeTruthy());
  expect(await holder()).toEqual(['', 'phone', '']);
  await second.stop();
  expect(await refusal(oldToken)).toBe('world-taken');
}, 20_000);

it('在电脑上移除手机再重新配对:App 自己的 World 直接能用,其余的配置还在', async () => {
  const port = await freePort();
  const { app, local, remote } = await startBot({ port });
  attach(phone(), await pair(local, remote), cable(port));
  await vi.waitFor(() => expect(app.assembly.slots.find((slot) => slot.id === 'phone')?.mounted).toBe(true));
  const { hubs } = await (await fetch(`${local}/api/link`)).json() as { hubs: Array<{ id: string }> };
  await post(`${local}/api/link/hubs/${hubs[0]!.id}/remove`);
  expect(app.assembly.definitions).toEqual([]);

  const again = phone();
  attach(again, await pair(local, remote), cable(port));
  await vi.waitFor(() => expect(again.host).toBeTruthy());
  expect(app.assembly.slot('phone').mounted).toBe(true);
}, 20_000);

it('全新的部署,从没配对过:本机的本体直接连上来就挂好,没装上的不留半截记录', async () => {
  const port = await freePort();
  const { app, local } = await startBot({ port });
  const connect = webSocketLink({ url: `${local.replace('http', 'ws')}${LINK_PATH}` });
  const add = vi.spyOn(app.assembly, 'addDefinition').mockRejectedValueOnce(new Error('装配层出错'));
  const world = phone();
  attach(world, '', { connect });
  // 第一次没装上,断开后本体自己重连,当成没见过的重新来
  await vi.waitFor(() => expect(world.seen.starts).toBe(1), { timeout: 5000 });
  expect(add).toHaveBeenCalledTimes(2);
  expect(app.assembly.slot('phone').mounted).toBe(true);
}, 15_000);

describe('不让过的', () => {
  /** 发一帧,回收到的第一帧;被关掉时回 'closed'。 */
  const poke = (url: string, frame: string | Uint8Array<ArrayBuffer>): Promise<unknown> => new Promise((done) => {
    const socket = new WebSocket(url);
    socket.onopen = () => socket.send(frame);
    socket.onmessage = ({ data }) => { done(JSON.parse(String(data))); socket.close(); };
    socket.onclose = () => done('closed');
  });

  it('设了访问密码时,本机端口上也要凭据才能挂 World;启动器给宿主的登录态能用', async () => {
    const port = await freePort();
    const { app, local } = await startBot({ port, password: 'secret' });
    const url = `${local.replace('http', 'ws')}${LINK_PATH}`;
    const connect = webSocketLink({ url });
    const refused = await new Promise((done) => { attach(phone(), '', { connect }, { onState: (state, detail) => { if (state === 'rejected') done(detail?.code); } }); });
    expect(refused).toBe('token');
    expect(app.assembly.definitions).toEqual([]);

    const world = phone();
    attach(world, app.webApp!.localToken()!, { connect });
    await vi.waitFor(() => expect(world.host).toBeTruthy());
    const { url: api, headers } = world.host.coreApi!()!;
    expect((await fetch(`${api}/api/status`, { headers })).status).toBe(200);
    expect((await fetch(`${api}/api/status`)).status).toBe(401);
  });

  it('握手前的坏帧、类型不对的字段、二进制帧和不合规矩的 id 只断开这一条连接,不写任何文件', async () => {
    const port = await freePort();
    const { app, local, remote } = await startBot({ port });
    const token = await pair(local, remote);
    const url = `ws://127.0.0.1:${port}${LINK_PATH}`;
    const hello = { t: 'hello', link: LINK_VERSION, token, world: 'x', instance: 'i', decl: { hash: 'h' } };
    expect(await poke(url, 'null')).toBe('closed');
    expect(await poke(url, new Uint8Array(1024))).toBe('closed');
    for (const bad of [{ ...hello, token: 5 }, { ...hello, world: '../../x' }, { ...hello, world: '__proto__' }, { ...hello, decl: null }]) {
      expect(await poke(url, JSON.stringify(bad))).toMatchObject({ t: 'reject', code: 'bad-hello' });
    }
    expect(app.assembly.definitions).toEqual([]);
    expect((await fetch(`${local}/api/status`)).status).toBe(200);
  });

  it('移除设备和关掉远程端口时,已经开着的 WebSocket 当场断', async () => {
    const port = await freePort();
    const { local, remote } = await startBot({ port });
    const open = async (token: string) => {
      const socket = new WebSocket(`${remote.replace('http', 'ws')}/ws/debug`, ['cortico', `token.${token}`]);
      await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
      return { closed: new Promise((done) => { socket.onclose = () => done(true); }) };
    };
    const first = await open(await pair(local, remote));
    const second = await open(await pair(local, remote));
    const { hubs, addresses } = await (await fetch(`${local}/api/link`)).json() as { hubs: Array<{ id: string; connected: boolean }>; addresses: string[] };
    // 没带 World、只开着页面的设备也算在线;只监听回环地址时没有可填的地址
    expect(hubs.map((hub) => hub.connected)).toEqual([true, true]);
    expect(addresses).toEqual([]);
    await post(`${local}/api/link/hubs/${hubs[0]!.id}/remove`);
    expect(await first.closed).toBe(true);
    expect((await post(`${local}/api/link/settings`, { enabled: false })).status).toBe(200);
    expect(await second.closed).toBe(true);
  });

  it('Core 关机途中本体推的事件不丢:重启后补上', async () => {
    const port = await freePort();
    // 停得慢的 World 把关机拖长,事件正好落在那段时间里
    const slow: WorldDefinition<WorldSection> = { id: 'slow', label: '慢', defaults: () => ({ enabled: true }), create: () => ({ id: 'slow', envPromptVars: () => null, tools: () => [], start: async () => {}, stop: () => new Promise((done) => setTimeout(done, 600)) }) };
    const first = await startBot({ port, worlds: [slow] });
    const world = phone();
    attach(world, await pair(first.local, first.remote), cable(port));
    await vi.waitFor(() => expect(world.host).toBeTruthy());
    const stopping = first.app.stop();
    await new Promise((done) => setTimeout(done, 200));
    const pushed = spoken(world.host, '关机途中说的');
    await stopping;
    bot = null;
    await startBot({ port });
    expect(await pushed).toMatchObject({ text: '关机途中说的' });
  }, 40_000);
});
