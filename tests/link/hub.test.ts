/** Hub 端到端:另一台机器上装的包经真的 WebSocket 接到一个真的 bot 上;本体是真的子进程,pnpm 是假的。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBot, type Bot } from '../../src/bot.ts';
import { loadDeployment } from '../../src/deploy.ts';
import type { ToolOutcome } from '../../src/core/types.ts';
import { nullLogger } from '../../src/core/util.ts';
import { loadExtensions } from '../../src/extensions.ts';
import { Hub } from '../../src/link/hub.ts';
import { fakePnpm, NAME, place } from './demo-package.ts';
import { FakeLLM, makeCfg, makeFakePersona } from '../core/helpers.ts';

let dir: string;
let bot: Bot | null = null;
let hub: Hub | null = null;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cortico-hub-')); });
afterEach(async () => {
  await hub?.close();
  await bot?.stop();
  hub = null;
  bot = null;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const freePort = async (): Promise<number> => {
  const { createServer } = await import('node:net');
  return new Promise((done) => { const server = createServer().listen(0, () => { const { port } = server.address() as { port: number }; server.close(() => done(port)); }); });
};

async function startCore(linkPort: number): Promise<{ app: Bot; local: string }> {
  const root = join(dir, 'core');
  mkdirSync(root, { recursive: true });
  const config = makeCfg({ worlds: {}, web: { port: 0, theme: 'mint' }, link: { enabled: true, port: linkPort, host: '127.0.0.1' } } as never);
  const app = createBot(loadDeployment({ defaults: () => config }, root, root), {
    id: 'fixture', defaults: () => config, build: () => ({ persona: makeFakePersona([]), llm: new FakeLLM() }),
  }, { extensions: await loadExtensions(root) });
  const { port } = await app.start();
  bot = app;
  return { app, local: `http://127.0.0.1:${port}` };
}

const hubDir = (): string => join(dir, 'hub');
const openHub = async (version = () => '1.0.0'): Promise<Hub> => {
  hub = await Hub.open({
    dir: hubDir(), app: { id: 'test-hub', name: '测试 Hub', version: '1' }, device: '客厅的电脑', language: 'zh', log: nullLogger(),
    run: fakePnpm(join(hubDir(), 'extensions'), version),
  });
  return hub;
};
const codeOf = async (local: string): Promise<string> => (await (await fetch(`${local}/api/link/code`, { method: 'POST' })).json() as { code: string }).code;
const instance = (app: Bot) => app.assembly.slot('demo').instance;
const who = async (app: Bot): Promise<{ pid: number; version: string; greeting: string }> =>
  JSON.parse((await instance(app).tools().find((tool) => tool.name === 'demo_who')!.handler({}, { role: 'main', log: nullLogger() }) as ToolOutcome).text) as { pid: number; version: string; greeting: string };
const ids = (app: Bot): string[] => app.assembly.definitions.map((definition) => definition.id);
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

it('配对后装好的 World 列到 Core 上、没启用时不起进程;启用才起,停用就收掉;换版本接着跑新版', async () => {
  const port = await freePort();
  const { app, local } = await startCore(port);
  place(join(hubDir(), 'extensions'), '1.0.0');
  let next = '1.0.0';
  const mine = await openHub(() => next);
  expect(mine.state()).toMatchObject({ target: null, worlds: [{ id: 'demo', running: false }] });

  await mine.pair(`127.0.0.1:${port}/`, await codeOf(local));
  await vi.waitFor(() => expect(ids(app)).toContain('demo'), { timeout: 5000 });
  expect(app.assembly.slot('demo').mounted).toBe(false);
  expect(mine.state().worlds).toMatchObject([{ id: 'demo', state: 'online', running: false }]);
  // 别处装的不算这台 Core 内建的:内建的在扩展页上停不了
  const { extensions } = await (await fetch(`${local}/api/extensions`)).json() as { extensions: Array<{ worldId?: string }> };
  expect(extensions.map((item) => item.worldId)).not.toContain('demo');
  expect(instance(app).webUi!('zh').lamps![0]).toMatchObject({ state: 'offline', hint: expect.stringContaining('客厅的电脑') });

  await app.assembly.activate('demo');
  const first = await who(app);
  expect(first).toMatchObject({ version: '1.0.0', greeting: 'hi' });
  expect(mine.state().worlds).toMatchObject([{ state: 'online', running: true }]);

  next = '1.1.0';
  place(join(dir, 'staging'), next);
  expect(await mine.extensions.install({ path: join(dir, 'staging', 'node_modules', NAME) })).toMatchObject({ restartRequired: false });
  await vi.waitFor(async () => expect(await who(app)).toMatchObject({ version: '1.1.0' }), { timeout: 15_000, interval: 200 });
  expect(alive(first.pid)).toBe(false);

  const { pid } = await who(app);
  await app.assembly.deactivate('demo');
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000 });
  await vi.waitFor(() => expect(mine.state().worlds).toMatchObject([{ state: 'online', running: false }]), { timeout: 5000 });
  await app.assembly.activate('demo');
  expect(await who(app)).toMatchObject({ version: '1.1.0' });
}, 90_000);

it('本体进程崩掉后自己接着跑;Core 重启后照样接上;Hub 上卸载之后 Core 不再列着它', async () => {
  const port = await freePort();
  let core = await startCore(port);
  place(join(hubDir(), 'extensions'), '1.0.0');
  const mine = await openHub();
  await mine.pair(`http://127.0.0.1:${port}`, await codeOf(core.local));
  await vi.waitFor(() => expect(ids(core.app)).toContain('demo'), { timeout: 5000 });
  await core.app.assembly.activate('demo');
  const { pid } = await who(core.app);
  process.kill(pid, 'SIGKILL');
  await vi.waitFor(async () => expect((await who(core.app)).pid).not.toBe(pid), { timeout: 20_000, interval: 200 });

  const before = (await who(core.app)).pid;
  await core.app.stop();
  bot = null;
  core = await startCore(port);
  expect(ids(core.app)).toContain('demo');
  await vi.waitFor(async () => expect((await who(core.app)).pid).toBe(before), { timeout: 20_000, interval: 200 });

  await mine.extensions.uninstall(NAME);
  expect(ids(core.app)).not.toContain('demo');
  expect(alive(before)).toBe(false);
}, 90_000);

it('没启用时用面板会临时起本体;不支持 Link 的包装不进来;配对码不对时说明原因', async () => {
  const port = await freePort();
  const { app, local } = await startCore(port);
  place(join(hubDir(), 'extensions'), '1.0.0');
  const mine = await openHub();
  await expect(mine.pair(`127.0.0.1:${port}`, '000000')).rejects.toThrow('pairing code is wrong');
  await expect(mine.pair('127.0.0.1:1', '000000')).rejects.toThrow('Cannot reach');
  await new Promise((done) => setTimeout(done, 1100));
  await mine.pair(`127.0.0.1:${port}`, await codeOf(local));
  await vi.waitFor(() => expect(ids(app)).toContain('demo'), { timeout: 5000 });
  expect(await instance(app).webUi!('zh').invoke!('main', 'where', [])).toMatchObject({ greeting: 'hi', dataDir: join(hubDir(), 'data') });
  expect(app.assembly.slot('demo').mounted).toBe(false);

  const plain = join(dir, 'plain');
  mkdirSync(plain);
  writeFileSync(join(plain, 'package.json'), JSON.stringify({ name: 'cortico-world-plain', version: '1.0.0', type: 'module', cortico: { kind: 'world', api: 6 } }));
  await expect(mine.extensions.install({ path: plain })).rejects.toThrow('does not support Cortico Link');
}, 60_000);

it('局域网里有人照抄 Core 的 id 时 Hub 不把 token 交过去,真的换了地址才跟过去', async () => {
  const [oldPort, newPort] = [await freePort(), await freePort()];
  let core = await startCore(oldPort);
  const mine = await openHub();
  await mine.pair(`127.0.0.1:${oldPort}`, await codeOf(core.local));
  await core.app.stop();
  bot = null;
  const { id } = mine.state().target!.core;
  const { createServer } = await import('node:http');
  const seen: string[] = [];
  const fake = createServer((req, res) => {
    seen.push(String(req.headers.authorization));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id, proof: 'abc' }));
  });
  const fakePort = await freePort();
  await new Promise<void>((done) => { fake.listen(fakePort, '127.0.0.1', done); });
  try {
    await mine.relocate([{ id, name: '', link: '', addresses: [`127.0.0.1:${fakePort}`] }]);
    expect(mine.state().target!.address).toBe(`http://127.0.0.1:${oldPort}`);
    expect(seen).toEqual(['undefined']);
    core = await startCore(newPort);
    await mine.relocate([{ id, name: '', link: '', addresses: [`127.0.0.1:${fakePort}`, `127.0.0.1:${newPort}`] }]);
    expect(mine.state().target!.address).toBe(`http://127.0.0.1:${newPort}`);
  } finally {
    fake.close();
  }
}, 40_000);
