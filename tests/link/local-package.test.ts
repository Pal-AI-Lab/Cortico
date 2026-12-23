/**
 * 清单写了 `cortico.link` 的扩展包:声明在子进程里取,本体在自己的进程里跑,装、更新、卸载都不重启。
 * 起真的子进程;pnpm 换成直接改目录的假的。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBot, type Bot } from '../../src/bot.ts';
import { loadDeployment } from '../../src/deploy.ts';
import type { ToolOutcome, WorldLifecycleEvent } from '../../src/core/types.ts';
import { nullLogger } from '../../src/core/util.ts';
import { ExtensionManager, loadExtensions, type ExtensionSet } from '../../src/extensions.ts';
import { fakePnpm, NAME, place } from './demo-package.ts';
import { FakeLLM, makeCfg, makeFakePersona } from '../core/helpers.ts';

let root: string;
let bot: Bot | null = null;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'cortico-linked-')); });
afterEach(async () => {
  await bot?.stop();
  bot = null;
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function startBot(extensions: ExtensionSet): Promise<{ app: Bot; lifecycle: WorldLifecycleEvent[] }> {
  // 设了访问密码:本机的本体也要拿得到能用的凭据
  const config = makeCfg({ worlds: {}, web: { port: 0, theme: 'mint', password: 'secret' } } as never);
  const loaded = { ...loadDeployment({ defaults: () => config }, root, root), repoRoot: root };
  const persona = makeFakePersona([]);
  const lifecycle: WorldLifecycleEvent[] = [];
  persona.onWorldLifecycle = (event) => { lifecycle.push(event); };
  const app = createBot(loaded, { id: 'fixture', defaults: () => config, worlds: extensions.worlds, build: () => ({ persona, llm: new FakeLLM() }) }, { extensions });
  bot = app;
  await app.start();
  return { app, lifecycle };
}

const call = (app: Bot, name: string): Promise<string | ToolOutcome> =>
  app.assembly.slot('demo').instance.tools().find((tool) => tool.name === name)!.handler({}, { role: 'main', log: nullLogger() });
const who = async (app: Bot): Promise<{ pid: number; version: string; greeting: string }> =>
  JSON.parse((await call(app, 'demo_who') as ToolOutcome).text) as { pid: number; version: string; greeting: string };
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

it('启动时在的包:本体在自己的进程里;进程意外退出后调用回失败回执、随后重起,停用后进程没了', async () => {
  place(join(root, 'extensions'), '1.0.0');
  const extensions = await loadExtensions(root);
  expect(extensions.records).toMatchObject([{ name: NAME, linked: true, loaded: true, worldId: 'demo', label: '演示' }]);
  expect(readdirSync(join(root, 'extensions', '.link'))).toEqual([`${NAME}@1.0.0.json`]);
  const { app, lifecycle } = await startBot(extensions);
  await app.assembly.activate('demo');
  const first = await who(app);
  expect(first).toMatchObject({ version: '1.0.0', greeting: 'hi' });
  expect(first.pid).not.toBe(process.pid);
  expect(await call(app, 'demo_status')).toMatchObject({ text: '200' });

  expect(await call(app, 'demo_crash')).toMatchObject({ failed: true, text: expect.stringContaining('不确定') });
  await vi.waitFor(() => expect(lifecycle.at(-1)).toMatchObject({ kind: 'restarted', id: 'demo' }), { timeout: 20_000, interval: 100 });
  const second = await who(app);
  expect(second.pid).not.toBe(first.pid);
  await app.assembly.deactivate('demo');
  expect(alive(second.pid)).toBe(false);
}, 60_000);

it('启动后装上、换版本、卸载再装都不用重启:换版本时启用着的接着跑新版,面板产物跟着换', async () => {
  mkdirSync(join(root, 'extensions'));
  const extensions = await loadExtensions(root);
  const { app } = await startBot(extensions);
  let next = '1.0.0';
  const manager = (app.webApp as unknown as { deps: { extensions: ExtensionManager } }).deps.extensions;
  (manager as unknown as { run: unknown }).run = fakePnpm(join(root, 'extensions'), () => next);
  const state = () => manager.list('zh').extensions.filter((item) => item.name === NAME).map((item) => [item.version, item.state]);

  expect(await manager.install({ name: NAME })).toMatchObject({ restartRequired: false });
  await app.assembly.activate('demo');
  const old = await who(app);

  next = '1.1.0';
  expect(await manager.install({ name: NAME, version: '1.1.0' })).toMatchObject({ restartRequired: false });
  expect(state()).toEqual([['1.1.0', 'loaded']]);
  expect(await who(app)).toMatchObject({ version: '1.1.0' });
  expect(alive(old.pid)).toBe(false);
  expect(manager.webUiAssets().map((asset) => asset.jsBytes.toString())).toEqual(['// 1.1.0']);

  await app.assembly.deactivate('demo');
  await manager.uninstall(NAME);
  expect(state()).toEqual([]);
  expect(app.assembly.definitions.map((definition) => definition.id)).not.toContain('demo');
  expect(await manager.install({ name: NAME })).toMatchObject({ restartRequired: false });
  expect(state()).toEqual([['1.1.0', 'loaded']]);
  await app.assembly.activate('demo');
  expect(await who(app)).toMatchObject({ version: '1.1.0' });
}, 90_000);

it('声明取不到时记为加载失败,理由里有子进程报的错,不存进缓存', async () => {
  place(join(root, 'extensions'), '1.0.0');
  writeFileSync(join(root, 'extensions', 'node_modules', NAME, 'index.js'), `throw new Error('缺一个文件');`);
  const { records, worlds } = await loadExtensions(root);
  expect(worlds).toEqual([]);
  expect(records[0]).toMatchObject({ loaded: false });
  expect(records[0]!.reason!('zh')).toContain('缺一个文件');
  expect(existsSync(join(root, 'extensions', '.link'))).toBe(false);
}, 30_000);

it('进程崩溃后等着重起时有人用面板:当场起一个、只起一个,World 接着跑', async () => {
  place(join(root, 'extensions'), '1.0.0');
  const { app, lifecycle } = await startBot(await loadExtensions(root));
  await app.assembly.activate('demo');
  const instance = app.assembly.slot('demo').instance;
  await call(app, 'demo_crash');
  const crashedAt = Date.now();
  expect(await instance.webUi!('zh').invoke!('main', 'where', [])).toMatchObject({ greeting: 'hi' });
  await vi.waitFor(() => expect(lifecycle.at(-1)).toMatchObject({ kind: 'restarted' }), { timeout: 5000 });
  const { pid } = await who(app);
  // 过了原来定好的重起时刻,还是这一个
  await new Promise((done) => setTimeout(done, Math.max(0, crashedAt + 4000 - Date.now())));
  expect((await who(app)).pid).toBe(pid);
}, 60_000);
