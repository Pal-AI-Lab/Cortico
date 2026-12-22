/** 扩展管理接口覆盖 World、provider 与 bot 包。 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebApp, type ExtensionInstallTarget } from '../../src/web/server.ts';
import { COMMENTS_PAGE_SIZE } from '../../src/extensions/market.ts';
import { nullLogger } from '../../src/core/util.ts';
import { LocalizedError } from '../../src/core/language.ts';
import { FakeStore } from './fakes.ts';

let app: WebApp;
let port: number;
let dir: string;
let mediaFile: string;
const installed: ExtensionInstallTarget[] = [];
const uninstalled: string[] = [];
let searched: Array<{ kind?: string }> = [];
const asked: string[] = [];

const base = () => `http://127.0.0.1:${port}`;
const get = async (path: string): Promise<{ status: number; body: any }> => {
  const r = await fetch(`${base()}${path}`);
  return { status: r.status, body: (await r.json()) as any };
};
const post = async (path: string, body?: unknown): Promise<{ status: number; body: any }> => {
  const r = await fetch(`${base()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as any };
};

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'webtest-extensions-'));
  mediaFile = join(dir, 'media.webp');
  writeFileSync(mediaFile, 'pixels');
  app = new WebApp({
    store: new FakeStore(),
    memoryDir: dir,
    dataDir: dir,
    getStatus: () => ({}),
    extensions: {
      list: () => ({
        dir: '/repo/extensions',
        extensions: [{ name: 'a', spec: '^1', version: '1.0.0', webUiClient: false, loaded: true, worldId: 'a', label: 'A', state: 'loaded' }],
      }),
      search: async (kind) => {
        searched.push({ ...(kind ? { kind } : {}) });
        return [{ name: 'hit', version: '1.0.0', description: 'd', downloads: { month: 1 }, dependents: 0, links: {}, installed: false, ...(kind ? { kind } : {}) }];
      },
      updates: async () => ({ updates: [{ name: 'a', installedVersion: '1.0.0', latestVersion: '1.1.0', problems: [] }], errors: [] }),
      searchPartial: (kind) => kind === 'bot',
      icon: (name) => {
        if (name === 'png-icon') { const file = join(dir, 'icon.png'); writeFileSync(file, PNG); return { file, type: 'image/png' }; }
        if (name === 'svg-icon') { const file = join(dir, 'icon.svg'); writeFileSync(file, '<svg xmlns="http://www.w3.org/2000/svg"/>'); return { file, type: 'image/svg+xml' }; }
        return null;
      },
      check: async (target, kind) => {
        if ('name' in target && target.name === 'wrong-kind') throw new Error('扩展实际类型为 provider，请切换到对应分类。');
        return { name: 'name' in target ? target.name : 'local', version: '1.0.0', kind: kind ?? 'world' };
      },
      packageInfo: async (name, version) => {
        asked.push(version ? `${name}@${version}` : name);
        if (name === 'bad name') throw new LocalizedError(() => '不是合法的 npm 包名: bad name');
        if (name === 'gone') throw new Error('registry 没有给出 gone 的 latest 版本');
        return {
          name, version: '1.0.0', versionCount: 1, history: [], warnings: [], frameworkApi: 4,
          dependencies: [], maintainers: [], links: { npm: `https://www.npmjs.com/package/${name}` }, installed: false,
        };
      },
      install: async (target) => {
        if ('name' in target && target.name === 'boom') throw new Error('不是合法的 npm 包名: boom');
        installed.push(target);
        return { output: '已安装', restartRequired: !('name' in target && target.name === 'y') };
      },
      uninstall: async (name) => {
        if (name === 'running') throw new LocalizedError(() => 'Extension in use', 409);
        uninstalled.push(name); return '已卸载';
      },
    },
    market: {
      // 这里只演从没读到过市场数据、改列 npm 的路径;按代读的列表见 tests/extensions/market.test.ts
      list: async (_kind, npmSearch) => ({ hits: (await npmSearch()).map((h) => ({ ...h, tags: ['t'] })), index: { tags: { t: { label: 'T', hint: 'h' } } }, npm: true }),
      risk: async (name) => (name === 'risky' ? { warnings: [{ id: 'unsafe', label: '不安全', hint: '能执行任意命令' }], note: '官方说明' } : null),
      feed: async () => ({ heroes: [], stories: [], pages: { discover: [{ id: 'set', type: 'collection', title: '合集', style: 'lockups', packages: ['hit'] }] } }),
      file: async (path) => (path === 'a/0123456789abcdef.webp' ? { file: mediaFile, type: 'image/webp' } : null),
      mergePackage: async (_name, detail) => ({ ...await detail, changelog: { '1.0.0': '第一版' } }),
      blocked: (name) => (name === 'a' ? '恶意代码' : undefined),
      indexBase: () => ({ configured: null, base: 'https://index.example.invalid' }),
      setIndexBase: () => ({ configured: null, base: 'https://index.example.invalid' }),
      account: () => ({}),
      login: async () => ({ userCode: 'C', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 5 }),
      logout: () => {},
      vote: async () => { throw new LocalizedError(() => '需要先登录 GitHub。', 428); },
      comments: async () => ({ comments: [], total: 0, pageSize: COMMENTS_PAGE_SIZE }),
      comment: async () => { throw new LocalizedError(() => '讨论帖还没开', 409); },
    },
    log: nullLogger(),
  });
  port = await app.start(0);
});

afterAll(async () => {
  await app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('/api/extensions', () => {
  it('清单原样转交', async () => {
    const r = await get('/api/extensions');
    expect(r.status).toBe(200);
    expect(r.body.dir).toBe('/repo/extensions');
    expect(r.body.extensions[0]).toMatchObject({ name: 'a', state: 'loaded' });
  });

  it('更新查询返回可用版本', async () => {
    const r = await get('/api/extensions/updates');
    expect(r.status).toBe(200);
    expect(r.body.updates).toMatchObject([{ name: 'a', latestVersion: '1.1.0' }]);
  });

  it('搜索列出一整类,回 { hits }', async () => {
    searched = [];
    const r = await get('/api/extensions/search');
    expect(r.status).toBe(200);
    expect(searched).toEqual([{}]);
    expect(r.body.hits[0].name).toBe('hit');
  });

  it('kind 原样透传;不给等于不限定;只认 worlds / provider,别的 400 且不打依赖', async () => {
    searched = [];
    const worlds = await get('/api/extensions/search?kind=world');
    expect(worlds.status).toBe(200);
    expect(worlds.body.hits[0].kind).toBe('world');
    await get('/api/extensions/search?kind=provider');
    expect(searched).toEqual([{ kind: 'world' }, { kind: 'provider' }]);
    const bad = await get('/api/extensions/search?kind=persona');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('persona');
    // 空串当没给:前端拼 URL 时少一个值不该变成一次 400
    expect((await get('/api/extensions/search?kind=')).status).toBe(200);
    expect(searched.length).toBe(3);
  });

  it('包详情:name 必给;包名不合法 400,registry 那头的失败 502', async () => {
    asked.length = 0;
    const ok = await get('/api/extensions/package?name=%40acme%2Fcortico-world-x');
    expect(ok.status).toBe(200);
    // 有市场时详情经它合进索引里的更新日志
    expect(ok.body).toMatchObject({ name: '@acme/cortico-world-x', frameworkApi: 4, changelog: { '1.0.0': '第一版' } });
    expect(asked).toEqual(['@acme/cortico-world-x']);
    expect((await get('/api/extensions/package')).status).toBe(400);
    expect((await get('/api/extensions/package?name=%20')).status).toBe(400);
    expect((await get('/api/extensions/package?name=bad%20name')).status).toBe(400);
    const upstream = await get('/api/extensions/package?name=gone');
    expect(upstream.status).toBe(502);
    expect(upstream.body.error).toContain('latest');
  });

  it('安装:name(+version)与 path 两种载荷,restartRequired 照依赖给的回;缺参 400;依赖拒绝 → 400 带原话', async () => {
    installed.length = 0;
    expect((await post('/api/extensions/install', { name: 'x', version: '^1' })).body).toMatchObject({ ok: true, restartRequired: true });
    expect((await post('/api/extensions/install', { name: 'y' })).body).toEqual({ ok: true, result: '已安装', restartRequired: false });
    expect((await post('/api/extensions/install', { path: '../mod' })).status).toBe(200);
    expect(installed).toEqual([{ name: 'x', version: '^1' }, { name: 'y' }, { path: '../mod' }]);
    expect((await post('/api/extensions/install', {})).status).toBe(400);
    expect((await post('/api/extensions/install', { name: '   ' })).status).toBe(400);
    const bad = await post('/api/extensions/install', { name: 'boom' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('boom');
  });

  it('卸载:{ name };缺参 400', async () => {
    uninstalled.length = 0;
    expect((await post('/api/extensions/uninstall', { name: 'a' })).body).toMatchObject({ ok: true, restartRequired: false });
    expect(uninstalled).toEqual(['a']);
    expect((await post('/api/extensions/uninstall', {})).status).toBe(400);
    expect((await post('/api/extensions/uninstall', { name: 'running' })).status).toBe(409);
    expect(uninstalled).toEqual(['a']);
  });

  it('能力位 extensions 跟着依赖走;没挂时四个端点都 503', async () => {
    expect((await get('/api/capabilities')).body.capabilities.extensions).toBe(true);
    const bare = new WebApp({ store: new FakeStore(), memoryDir: dir, dataDir: dir, getStatus: () => ({}), log: nullLogger() });
    const p2 = await bare.start(0);
    try {
      const caps = await (await fetch(`http://127.0.0.1:${p2}/api/capabilities`)).json() as any;
      expect(caps.capabilities.extensions).toBe(false);
      expect(caps.capabilities.restart).toBe(false);
      expect((await fetch(`http://127.0.0.1:${p2}/api/extensions`)).status).toBe(503);
      expect((await fetch(`http://127.0.0.1:${p2}/api/extensions/updates`)).status).toBe(503);
      expect((await fetch(`http://127.0.0.1:${p2}/api/extensions/search`)).status).toBe(503);
      expect((await fetch(`http://127.0.0.1:${p2}/api/extensions/package?name=x`)).status).toBe(503);
      expect((await fetch(`http://127.0.0.1:${p2}/api/extensions/install`, { method: 'POST' })).status).toBe(503);
      expect((await fetch(`http://127.0.0.1:${p2}/api/extensions/uninstall`, { method: 'POST' })).status).toBe(503);
    } finally {
      await bare.stop();
    }
  });
});

describe('扩展市场', () => {
  it('清单带拉黑原因、搜索带索引;市场给的 428 与 409 原样作状态码;vote 只认 up、down 与 null', async () => {
    expect((await get('/api/extensions')).body.extensions[0].blocked).toBe('恶意代码');
    const searched = await get('/api/extensions/search');
    expect(searched.body).toMatchObject({ hits: [{ name: 'hit', tags: ['t'] }], index: { tags: { t: { label: 'T' } } } });
    expect((await post('/api/extensions/vote', { name: 'hit', vote: 'up' })).status).toBe(428);
    expect((await post('/api/extensions/vote', { name: 'hit', vote: 'sideways' })).status).toBe(400);
    expect((await post('/api/extensions/comments', { name: 'hit', body: 'x' })).status).toBe(409);
    expect((await post('/api/extensions/comments', { name: 'hit', body: '  ' })).status).toBe(400);
    expect((await get('/api/extensions/comments?name=hit')).body).toEqual({ comments: [], total: 0, pageSize: COMMENTS_PAGE_SIZE });
  });
  it('编辑内容原样回;媒体文件按缓存回、带长期缓存头,源上没有 404', async () => {
    expect((await get('/api/extensions/feed')).body.pages).toEqual({ discover: [{ id: 'set', type: 'collection', title: '合集', style: 'lockups', packages: ['hit'] }] });
    const media = await fetch(`http://127.0.0.1:${port}/api/extensions/market-file?path=${encodeURIComponent('a/0123456789abcdef.webp')}`);
    expect(media.status).toBe(200);
    expect(media.headers.get('content-type')).toBe('image/webp');
    expect(media.headers.get('cache-control')).toContain('immutable');
    expect(await media.text()).toBe('pixels');
    expect((await fetch(`http://127.0.0.1:${port}/api/extensions/market-file?path=${encodeURIComponent('a/ffffffffffffffff.webp')}`)).status).toBe(404);
  });
});

describe('安装前检查、搜索是否不全与进程生命周期', () => {
  it('搜索回复带 partial;包详情可指定版本', async () => {
    expect((await get('/api/extensions/search?kind=bot')).body.partial).toBe(true);
    expect((await get('/api/extensions/search?kind=world')).body.partial).toBe(false);
    asked.length = 0;
    await get('/api/extensions/package?name=tagged&version=next');
    expect(asked).toEqual(['tagged@next']);
  });

  it('check:目标与类别透传;依赖拒绝是 400 带原话;缺目标与类别不认各自 400', async () => {
    const ok = await post('/api/extensions/check', { target: { name: 'example', version: '1.0.0' }, kind: 'bot' });
    expect(ok.body).toEqual({ name: 'example', version: '1.0.0', kind: 'bot' });
    // 市场知道的风险一并回给页面
    expect((await post('/api/extensions/check', { target: { name: 'risky' }, kind: 'world' })).body.risk).toEqual({ warnings: [{ id: 'unsafe', label: '不安全', hint: '能执行任意命令' }], note: '官方说明' });
    const refused = await post('/api/extensions/check', { target: { name: 'wrong-kind' }, kind: 'world' });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain('provider');
    expect((await post('/api/extensions/check', { kind: 'world' })).status).toBe(400);
    expect((await post('/api/extensions/check', { target: { path: 1 } })).status).toBe(400);
    expect((await post('/api/extensions/check', { target: { name: 'example' }, kind: 'persona' })).status).toBe(400);
  });

  it('lifecycle:bootId 与 deployment 在进程内不变,markReady 之后 ready', async () => {
    const before = await get('/api/run/lifecycle');
    app.markReady();
    const after = await get('/api/run/lifecycle');
    expect(before.body.ready).toBe(false);
    expect(after.body).toMatchObject({ bootId: before.body.bootId, deployment: before.body.deployment, ready: true });
  });
});

describe('/api/extensions/icon', () => {
  const raw = (path: string) => fetch(`http://127.0.0.1:${port}${path}`);
  it('按包名给出图标文件,类型取扩展名;不许浏览器猜类型', async () => {
    const png = await raw('/api/extensions/icon?name=png-icon&v=1.0.0');
    expect(png.status).toBe(200);
    expect(png.headers.get('content-type')).toContain('image/png');
    expect(png.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await png.arrayBuffer())).toEqual(PNG);
  });
  it('SVG 带禁脚本、禁外部资源的 CSP', async () => {
    const svg = await raw('/api/extensions/icon?name=svg-icon');
    expect(svg.headers.get('content-type')).toContain('image/svg+xml');
    expect(svg.headers.get('content-security-policy')).toContain("default-src 'none'");
  });
  it('没有图标 404,缺包名 400', async () => {
    expect((await raw('/api/extensions/icon?name=plain')).status).toBe(404);
    expect((await raw('/api/extensions/icon')).status).toBe(400);
  });
});
