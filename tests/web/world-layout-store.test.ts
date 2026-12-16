/** 「我的 World」布局：`world-layout.json` 的读写与 `/api/worlds/layout`。 */
import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebApp } from '../../src/web/server.ts';
import { WORLD_LAYOUT_FILE, readDeploymentWorldLayout } from '../../src/web/world-layout-store.ts';
import { WORLD_LAYOUT_VERSION, parseWorldLayout } from '../../src/web/shared/world-layout.ts';
import { nullLogger } from '../../src/core/util.ts';
import { FakeStore } from './fakes.ts';

const dirs: string[] = [];
const apps: WebApp[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'webtest-world-layout-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const LAYOUT = {
  top: ['group:voice', 'world:core', 'not-installed-mod'],
  groups: { voice: { id: 'voice', name: '语音', collapsed: true, items: ['tts-mod'] } },
};

describe('parseWorldLayout', () => {
  it('补上分组的 id 与折叠状态，丢掉野键，把 top 里漏掉的分组接到末尾', () => {
    const parsed = parseWorldLayout({ version: WORLD_LAYOUT_VERSION, top: ['a'], groups: { g: { name: 'G', items: ['b'], extra: 1 } }, extra: 1 });
    expect(parsed).toEqual({ layout: { top: ['a', 'group:g'], groups: { g: { id: 'g', name: 'G', collapsed: false, items: ['b'] } } } });
  });

  it('重复的键、指向不存在分组的 token、形状不对与更新的版本都给出问题', () => {
    expect(parseWorldLayout({ top: ['a'], groups: { g: { name: 'G', items: ['a'] } } })).toEqual({ problem: { kind: 'duplicate', key: 'a' } });
    expect(parseWorldLayout({ top: ['group:constructor'], groups: {} })).toEqual({ problem: { kind: 'missingGroup', token: 'group:constructor' } });
    for (const bad of [null, [], { top: 'a', groups: {} }, { top: [1], groups: {} }, { top: [], groups: { g: { name: 'G', items: ['group:h'] } } },
      { top: [], groups: { g: { name: 'G', items: [], collapsed: 'yes' } } }, { top: [''], groups: {} }, { version: WORLD_LAYOUT_VERSION + 1, top: [], groups: {} }]) {
      expect(parseWorldLayout(bad)).toEqual({ problem: { kind: 'shape' } });
    }
  });

  it('分组 id 可以叫 __proto__', () => {
    const parsed = parseWorldLayout(JSON.parse('{"top":["group:__proto__"],"groups":{"__proto__":{"name":"P","items":[]}}}'));
    expect('layout' in parsed && Object.keys(parsed.layout.groups)).toEqual(['__proto__']);
  });
});

describe('/api/worlds/layout', () => {
  async function serve(botDir?: string): Promise<{ base: string; dir: string }> {
    const dir = tempDir();
    const app = new WebApp({ store: new FakeStore(), memoryDir: dir, dataDir: dir, log: nullLogger(), getStatus: () => ({}), botDir: botDir ?? dir });
    apps.push(app);
    return { base: `http://127.0.0.1:${await app.start(0)}`, dir };
  }
  const post = (base: string, body: string) => fetch(`${base}/api/worlds/layout`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });

  it('没有文件时回 null;POST 存下带版本号的文件,GET 原样读回，没装上的键也留着', async () => {
    const { base, dir } = await serve();
    expect(await (await fetch(`${base}/api/worlds/layout`)).json()).toEqual({ layout: null });
    const posted = await (await post(base, JSON.stringify(LAYOUT))).json();
    expect(posted).toEqual({ ok: true, layout: LAYOUT });
    expect(JSON.parse(readFileSync(join(dir, WORLD_LAYOUT_FILE), 'utf8'))).toEqual({ version: WORLD_LAYOUT_VERSION, ...LAYOUT });
    expect(await (await fetch(`${base}/api/worlds/layout`)).json()).toEqual({ layout: LAYOUT });
  });

  it('不合法的正文回 400,文件不动', async () => {
    const { base, dir } = await serve();
    await post(base, JSON.stringify(LAYOUT));
    const before = readFileSync(join(dir, WORLD_LAYOUT_FILE), 'utf8');
    for (const body of ['{ 不是 JSON', '[]', JSON.stringify({ ...LAYOUT, top: [...LAYOUT.top, 'tts-mod'] }), JSON.stringify({ top: ['group:gone'], groups: {} })]) {
      const res = await post(base, body);
      expect(res.status).toBe(400);
    }
    expect((await (await post(base, JSON.stringify({ top: ['a', 'a'], groups: {} }))).json() as { error: string }).error).toContain('a');
    expect(readFileSync(join(dir, WORLD_LAYOUT_FILE), 'utf8')).toBe(before);
  });

  it('文件读不成时 GET 回 500 并带上原因', async () => {
    const { base, dir } = await serve();
    writeFileSync(join(dir, WORLD_LAYOUT_FILE), '{ 坏了', 'utf8');
    const broken = await fetch(`${base}/api/worlds/layout`);
    expect(broken.status).toBe(500);
    expect((await broken.json() as { error: string }).error).toContain(WORLD_LAYOUT_FILE);
    writeFileSync(join(dir, WORLD_LAYOUT_FILE), JSON.stringify({ top: ['x-mod', 'x-mod'], groups: {} }), 'utf8');
    expect(readDeploymentWorldLayout(dir)).toEqual({ problem: { kind: 'duplicate', key: 'x-mod' } });
    const invalid = await fetch(`${base}/api/worlds/layout`);
    expect(invalid.status).toBe(500);
    expect((await invalid.json() as { error: string }).error).toContain('x-mod');
  });

  it('没有部署目录时两条都是 503,也不写文件', async () => {
    const { base, dir } = await serve('');
    expect((await fetch(`${base}/api/worlds/layout`)).status).toBe(503);
    expect((await post(base, JSON.stringify(LAYOUT))).status).toBe(503);
    expect(existsSync(join(dir, WORLD_LAYOUT_FILE))).toBe(false);
  });
});
