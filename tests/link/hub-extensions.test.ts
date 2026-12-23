/** 连着别处的 Core 时,Hub 把两台机器的扩展合成一份;Core 是假的,只答用到的几条路由。 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nullLogger } from '../../src/core/util.ts';
import { Hub } from '../../src/link/hub.ts';
import { serveHub, type HubServer } from '../../src/link/hub-server.ts';
import { fakePnpm, NAME, place } from './demo-package.ts';

const OTHER_OS = process.platform === 'win32' ? 'linux' : 'win32';
const PACKAGES: Record<string, { linked: boolean; os?: string[] }> = {
  [NAME]: { linked: true, os: [process.platform] },
  'cortico-world-plain': { linked: false },
  'cortico-world-here-only': { linked: false, os: [process.platform] },
  'cortico-world-there-only': { linked: true, os: [OTHER_OS] },
  'cortico-world-on-core': { linked: true },
};

let dir: string;
let core: Server;
let hub: Hub;
let control: HubServer;
/** Core 收到的装卸。 */
let onCore: Array<{ path: string; body: unknown; token: string | undefined }>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cortico-hub-ext-'));
  onCore = [];
  core = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk: Buffer) => { text += chunk; });
    req.on('end', () => {
      const body = text ? JSON.parse(text) as { name?: string; target?: { name: string } } : undefined;
      const answer = (value: unknown, status = 200): void => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value)); };
      const path = req.url!.split('?')[0];
      if (path === '/api/extensions') { answer({ dir: '/srv/ext', platform: OTHER_OS, extensions: [{ name: 'cortico-world-on-core', state: 'loaded' }, { name: NAME, state: 'removed' }] }); return; }
      if (path === '/api/worlds') { answer({ worlds: [{ id: 'demo', status: 'active', label: '演示', visible: false }] }); return; }
      if (path === '/api/extensions/check') { answer({ name: body!.target!.name, version: '1.0.0', kind: 'world', ...PACKAGES[body!.target!.name], risk: { warnings: [] } }); return; }
      if (path === '/api/extensions/search') { answer({ hits: Object.keys(PACKAGES).map((name) => ({ name, installed: false })) }); return; }
      if (path === '/api/extensions/market-file') { res.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from([1, 2, 3])); return; }
      if (req.method === 'POST') { onCore.push({ path: path!, body, token: req.headers.authorization }); answer({ ok: true, result: '装到 Core 了', restartRequired: true }); return; }
      answer({}, 404);
    });
  });
  await new Promise<void>((done) => { core.listen(0, '127.0.0.1', done); });
  mkdirSync(join(dir, 'extensions'), { recursive: true });
  writeFileSync(join(dir, 'hub.json'), JSON.stringify({
    address: `http://127.0.0.1:${(core.address() as AddressInfo).port}`, token: 'device-token', hub: 'h', core: { id: 'c', name: '机房' },
  }));
});
afterEach(async () => {
  await control.close();
  await hub.close();
  core.closeAllConnections();
  await new Promise((done) => { core.close(done); });
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function open(): Promise<void> {
  hub = await Hub.open({
    dir, app: { id: 'test-hub', name: '测试 Hub', version: '1' }, language: 'zh', log: nullLogger(), run: fakePnpm(join(dir, 'extensions'), () => '1.0.0'),
  });
  // 本机的管理器装之前自己再查一次声明,这里不联网
  Object.assign(hub.extensions, { check: async () => ({ name: NAME, version: '1.0.0', kind: 'world', linked: true }) });
  control = await serveHub(hub);
}
const call = async <T>(path: string, body?: unknown): Promise<T & { error?: string }> => (await fetch(`http://127.0.0.1:${control.port}${path}`, {
  headers: { authorization: `Bearer ${control.token}`, 'content-type': 'application/json', 'x-cortico-language': 'zh' },
  ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
})).json() as Promise<T & { error?: string }>;
const listed = async (): Promise<Record<string, unknown>> =>
  Object.fromEntries((await call<{ extensions: Array<{ name: string; place: string; state: string }> }>('/api/extensions')).extensions
    .filter((item) => item.state !== 'removed').map((item) => [item.name, item.place]));

it('支持 Link 的装在这台机器上,其余的带着设备的 token 装到 Core 那台;已经装着的在哪台就更新哪台', async () => {
  await open();
  await call('/api/extensions/install', { name: NAME });
  expect(onCore).toEqual([]);
  expect(await listed()).toEqual({ [NAME]: 'hub', 'cortico-world-on-core': 'core' });

  expect((await call<{ result: string }>('/api/extensions/install', { name: 'cortico-world-plain' })).result).toContain('机房');
  await call('/api/extensions/install', { name: 'cortico-world-on-core' });
  expect(onCore.map(({ body, token }) => [body, token])).toEqual([
    [{ name: 'cortico-world-plain' }, 'Bearer device-token'], [{ name: 'cortico-world-on-core' }, 'Bearer device-token'],
  ]);
});

it('要装到的那台机器跑不了时说清楚是哪台、为什么', async () => {
  await open();
  const here = await call('/api/extensions/check', { target: { name: 'cortico-world-here-only' } });
  expect(here.error).toContain('不支持 Cortico Link');
  expect(here.error).toContain(OTHER_OS);
  expect((await call('/api/extensions/install', { name: 'cortico-world-there-only' })).error).toContain(process.platform);
  expect(onCore).toEqual([]);
});

it('这台机器上的 World 带着 Core 那边的开关状态,搜索结果标成已装;卸载只动它所在的那台,别的路由原样转过去', async () => {
  place(join(dir, 'extensions'), '1.0.0');
  await open();
  const { extensions, platform } = await call<{ platform: string; extensions: Array<Record<string, unknown>> }>('/api/extensions');
  expect(extensions[0]).toMatchObject({ name: NAME, enabled: true, hidden: true, label: '演示' });
  expect(platform).toBe('');
  const { hits } = await call<{ hits: Array<{ name: string; installed: boolean }> }>('/api/extensions/search?kind=world');
  expect(hits.filter((hit) => hit.installed).map((hit) => hit.name)).toEqual([NAME]);

  await call('/api/extensions/uninstall', { name: 'cortico-world-on-core' });
  expect(onCore.map(({ path }) => path)).toEqual(['/api/extensions/uninstall']);
  await call('/api/extensions/uninstall', { name: NAME });
  expect(onCore).toHaveLength(1);
  expect(await listed()).toEqual({ 'cortico-world-on-core': 'core' });

  const file = await fetch(`http://127.0.0.1:${control.port}/api/extensions/market-file?path=a.png`, { headers: { authorization: `Bearer ${control.token}` } });
  expect(file.headers.get('content-type')).toBe('image/png');
  expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3]);
});
