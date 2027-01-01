/**
 * 扩展市场:按代读市场数据(列表、风险、编辑内容、媒体、详情)、缓存与换源、设备码登录、投票与评论。
 * GitHub 由一个按地址与 GraphQL 操作分派的假 fetch 代替:Pages 站点、数据分支与镜像各是一份内存里的文件表,
 * OAuth 端点与讨论区状态也在内存里。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMMENTS_PAGE_SIZE, ExtensionMarket, GITHUB_TOKEN_FILE, SNAPSHOT_FILE } from '../../src/extensions/market.ts';
import { writeMarketSnapshot } from '../../scripts/market-snapshot.ts';
import { LocalizedError } from '../../src/core/language.ts';
import { nullLogger } from '../../src/core/util.ts';
import type { ExtensionComment, ExtensionPackageDetail, ExtensionSearchHit } from '../../src/web/server.ts';

const PAGES = 'https://pal-ai-lab.github.io/cortico-extensions';
const MIRROR = 'https://mirror.example.invalid/market';
const CONTENTS = 'https://api.github.com/repos/Pal-AI-Lab/cortico-extensions/contents';

const bi = (zh: string, en: string) => ({ zh, en });
const hit = (name: string, extra: Partial<ExtensionSearchHit> = {}): ExtensionSearchHit => ({
  name, version: '1.0.0', description: '', downloads: { month: 0 }, dependents: 0, links: {}, installed: false, ...extra,
});

interface Discussion { id: string; number: number; title: string; reactions: Record<string, Set<string>>; comments: Array<ExtensionComment & { minimized?: boolean; replies: Array<ExtensionComment & { minimized?: boolean }> }> }

/** 内存里的 GitHub:Pages 与镜像的文件按路径给,GraphQL 按查询里出现的操作名分派;`calls` 记下每次变更的操作。 */
function fakeGithub(viewer = 'me') {
  const raw = new Map<string, unknown>();
  const mirror = new Map<string, unknown>();
  /** 数据分支;没放文件时这条路也不通 */
  const branch = new Map<string, unknown>();
  const authorizations: Array<string | null> = [];
  const discussions: Discussion[] = [];
  const calls: string[] = [];
  let pagesDown = false;
  let pagesGate: Promise<void> | null = null;
  let pollsBeforeGrant = 1;
  const node = (id: string) => discussions.find((d) => d.id === id)!;
  const gqlComment = (c: ExtensionComment & { minimized?: boolean }) => ({ id: c.id, body: c.body, createdAt: c.createdAt, isMinimized: !!c.minimized, author: { login: c.author } });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    // 指针带时间参数绕过 CDN 缓存;内存站点按不带参数的路径找
    const file = (files: Map<string, unknown>, path: string) => { path = path.replace(/\?.*$/, ''); return files.has(path) ? json(files.get(path)) : new Response('404: Not Found', { status: 404 }); };
    if (url.startsWith(`${PAGES}/`)) {
      await pagesGate;
      if (pagesDown) throw new TypeError('fetch failed');
      return file(raw, url.slice(PAGES.length + 1));
    }
    if (url.startsWith(`${CONTENTS}/`) && url.endsWith('?ref=market-data')) {
      if (!branch.size) throw new TypeError('fetch failed');
      authorizations.push(new Headers(init?.headers).get('authorization'));
      return file(branch, url.slice(CONTENTS.length + 1));
    }
    if (url.startsWith(`${MIRROR}/`)) return file(mirror, url.slice(MIRROR.length + 1));
    if (url === 'https://github.com/login/device/code') {
      return json({ device_code: 'dev-1', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 0 });
    }
    if (url === 'https://github.com/login/oauth/access_token') {
      return json(pollsBeforeGrant-- > 0 ? { error: 'authorization_pending' } : { access_token: 'tok', token_type: 'bearer' });
    }
    if (url === 'https://api.github.com/user') return json({ login: viewer, avatar_url: 'https://avatars.example.invalid/me' });
    if (url === 'https://api.github.com/graphql') {
      const { query, variables: v } = JSON.parse(String(init!.body)) as { query: string; variables: Record<string, string | null> };
      if (query.includes('removeReaction')) { calls.push(`remove ${v.content}`); node(v.id!).reactions[v.content!]!.delete(viewer); return json({ data: { removeReaction: {} } }); }
      if (query.includes('addReaction')) { calls.push(`add ${v.content}`); node(v.id!).reactions[v.content!]!.add(viewer); return json({ data: { addReaction: {} } }); }
      if (query.includes('addDiscussionComment')) {
        calls.push(`comment ${v.replyTo ?? '-'}`);
        const comment = { id: `c${Date.now()}`, author: viewer, body: v.body!, createdAt: '2026-10-15T00:00:00Z', replies: [] };
        const d = node(v.id!);
        if (v.replyTo) d.comments.find((c) => c.id === v.replyTo)!.replies.push(comment); else d.comments.push(comment);
        return json({ data: { addDiscussionComment: { comment: gqlComment(comment) } } });
      }
      if (query.includes('discussions(')) {
        return json({ data: { repository: { discussions: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: discussions.map((d) => ({ id: d.id, title: d.title, url: `https://github.com/d/${d.number}`, category: { slug: 'extensions' } })) } } } });
      }
      const d = node(v.id!);
      if (query.includes('reactionGroups')) {
        return json({ data: { node: {
          url: `https://github.com/d/${d.number}`,
          reactionGroups: Object.entries(d.reactions).map(([content, users]) => ({ content, viewerHasReacted: users.has(viewer), reactors: { totalCount: users.size } })),
          comments: { totalCount: d.comments.length, nodes: d.comments.map((c) => ({ replies: { totalCount: c.replies.length } })) },
        } } });
      }
      // comments(last: N, before: cursor):游标是从旧到新的下标
      const size = Number(/last: (\d+)/.exec(query)![1]);
      const end = v.before ? Number(v.before) : d.comments.length;
      const start = Math.max(0, end - size);
      return json({ data: { node: {
        url: `https://github.com/d/${d.number}`,
        comments: {
          totalCount: d.comments.length,
          pageInfo: { hasPreviousPage: start > 0, startCursor: String(start) },
          nodes: d.comments.slice(start, end).map((c) => ({ ...gqlComment(c), replies: { nodes: c.replies.map(gqlComment) } })),
        },
      } } });
    }
    throw new Error(`unexpected ${url}`);
  });
  return {
    fetch: fetch as unknown as typeof globalThis.fetch,
    /** 每次请求的地址 */
    urls: () => fetch.mock.calls.map(([input]) => String(input)),
    raw, mirror, branch, authorizations, discussions, calls,
    /** 站点的回应等它放行 */
    set pagesGate(value: Promise<void>) { pagesGate = value; },
    set pagesDown(value: boolean) { pagesDown = value; },
    set pollsBeforeGrant(value: number) { pollsBeforeGrant = value; },
    addDiscussion(title: string, number: number): Discussion {
      const d: Discussion = { id: `D${number}`, number, title, reactions: { THUMBS_UP: new Set(), THUMBS_DOWN: new Set() }, comments: [] };
      discussions.push(d);
      return d;
    },
  };
}

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'extension-market-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const signIn = () => writeFileSync(join(dir, GITHUB_TOKEN_FILE), JSON.stringify({ token: 'tok', login: 'me' }));
const statusOf = async (promise: Promise<unknown>) => promise.then(() => 200, (err: unknown) => (err instanceof LocalizedError ? err.status : 0));

const GEN = '0123456789ab';
const OTHER_GEN = 'ba9876543210';
const RULES = {
  schema: 2,
  official: { maintainers: ['maintainer'], githubOwners: ['Pal-AI-Lab'] },
  tags: {
    blue: { style: 'official', label: bi('蓝', 'Blue'), hint: bi('蓝说明', 'Blue hint') },
    plain: { label: bi('普通', 'Plain'), hint: bi('普通说明', 'Plain hint') },
    red: { style: 'warning', label: { ...bi('红', 'Red'), ja: '赤' }, hint: { ...bi('红说明', 'Red hint'), ja: '赤の説明' } },
  },
  categories: {
    games: { tags: ['plain'], label: { ...bi('游戏', 'Games'), ja: 'ゲーム' }, hint: bi('一起玩', 'Play') },
    other: { tags: ['plain'], label: bi('客户端的', 'Client'), hint: bi('', '') },
    broken: { label: bi('坏', 'Broken'), hint: bi('', '') },
  },
  certified: ['cortico-world-a'],
  newDays: 14,
  blocked: { packages: { 'cortico-world-bad': bi('恶意代码', 'Malicious code') }, publishers: { villain: bi('冒名', 'Impersonation') } },
  overrides: { 'cortico-world-a': { note: bi('官方说明', 'Official note'), supersededBy: 'cortico-world-a2' }, 'cortico-world-fresh': { addTags: ['red'], note: bi('新包说明', 'Fresh note') } },
  sticky: { 'cortico-world-fresh': ['plain'] },
};
const WINDOW = { from: '2026-12-04', to: '2026-12-17', previousFrom: '2026-11-20', previousTo: '2026-12-03' };
/** 假站点按 `JSON.stringify` 回文件,按内容命名的文件哈希也按它算。 */
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hash12 = (value: unknown) => sha(value).slice(0, 12);
const entry = (name: string, extra: Record<string, unknown> = {}) => ({ name, kind: 'world', version: '1.0.0', detail: 'aaaaaaaaaaaa', ...extra });
const STATS = {
  schema: 2,
  window: WINDOW,
  packages: { 'cortico-world-a': { downloads: { total: 90, month: 30, week: 7, recent: 20, previous: 10 }, rating: { up: 3, down: 1, comments: 2, discussion: 7 }, comments: '222222222222' } } as Record<string, unknown>,
};
const LIST = {
  schema: 2,
  packages: [
    entry('cortico-world-a', {
      authors: [{ name: 'Author' }, { name: 'Helper' }], maintainers: ['maintainer'], os: ['win32'], official: true, isNew: true, tags: ['plain', 'red', 'blue'],
      icon: 'a/0123456789abcdef.webp', screenshots: ['a/fedcba9876543210.webp'], screenshotColors: ['#112233'], summary: { tools: 2, events: 1 }, notes: true,
      detail: '111111111111',
    }),
    entry('@scope/cortico-world-x', { detail: '333333333333' }),
    entry('cortico-world-evil', { maintainers: ['villain'] }),
    entry('cortico-provider-p', { kind: 'provider' }),
  ],
};
const TEXT = {
  zh: { schema: 2, packages: { 'cortico-world-a': { displayName: '甲', description: '读甲。' } } },
  en: { schema: 2, packages: { 'cortico-world-a': { displayName: 'A', description: 'Reads A.' } } },
};
const postText = (lang: 'zh' | 'en', extra: Record<string, unknown> = {}) => ({
  title: lang === 'zh' ? '甲' : 'A', summary: lang === 'zh' ? '读甲' : 'Reads A', ...extra,
  article: [
    { kind: 'lede', runs: [{ text: lang === 'zh' ? '开头' : 'Lede' }, { text: '1', note: 1 }, { text: 'x', note: 0 },
      { text: 'x^2', math: { t: 'math', c: [{ t: 'msup', a: { class: 'tml-x sf-hero evil', style: 'color:#ff0000;background:url(x);padding: 1em', onclick: 'x', mathvariant: 'normal' }, c: [{ t: 'mi', c: ['x'] }, { t: 'mn', c: ['2'] }] }] } },
      { text: 'y', math: { t: 'math', c: [{ t: 'script', c: ['alert(1)'] }] } }] },
    { kind: 'image', src: 'a/3333333333333333.webp', caption: 'Figure', color: '#334455' },
    { kind: 'steps', start: 3, items: [{ runs: [{ text: 'One' }] }] }, { kind: 'list', items: [{ runs: [{ text: 'Dot' }], checked: true }] },
    { kind: 'table', head: [[{ text: 'Item' }], [{ text: 'Price' }]], align: [null, 'right'], rows: [[[{ text: 'A' }], [{ text: 'Free' }]]] },
    { kind: 'rule' },
    { kind: 'math', tex: 'a', math: { t: 'math', a: { display: 'block' }, c: [{ t: 'mi', c: ['a'] }] } },
    { kind: 'math', tex: 'b', math: { t: 'mrow' } },
    { kind: 'notes', items: [{ runs: [{ text: 'Note', href: 'https://example.com' }] }] },
    { kind: 'quote', blocks: [{ kind: 'notes', items: [{ runs: [{ text: 'Nested' }] }] }] },
  ],
});
const FEED = {
  schema: 2,
  posts: [
    { id: 'event-a', package: 'cortico-world-a', kind: 'event', starts: '2026-12-10T00:00Z', ends: '2099-01-01T00:00Z', coverColors: ['#111111', 'red'], cover: 'a/4444444444444444.webp',
      text: { zh: { title: '活动', summary: '正文', article: [{ kind: 'p', runs: [{ text: '段' }] }] }, en: { title: 'Event', summary: 'Body', article: [{ kind: 'p', runs: [{ text: 'Para' }] }] } } },
    { id: 'hero-a', package: 'cortico-world-a', kind: 'story', starts: '2026-12-01T00:00Z', ends: '2099-06-01T00:00Z', coverColors: ['#111111', '#222222', '#333333', '#444444'], cover: 'a/1111111111111111.webp', video: 'a/2222222222222222.webm', eyebrow: 'guide',
      text: { zh: postText('zh'), en: postText('en') } },
  ],
  shelves: {
    now: { type: 'happening' },
    set: { type: 'collection', title: bi('合集', 'Set'), subtitle: bi('副', 'Sub'), style: 'tiles', packages: ['cortico-world-a'] },
    hot: { type: 'chart', chart: 'hot' },
  },
  layout: {
    heroes: ['hero-a', 'missing'],
    pages: { discover: ['now', 'set', 'hot'], 'category:game': ['set'] },
  },
};

/** 在内存站点上放好一代:`pointer.json` 指向 `generation` 与统计文件,首屏文件放进 `g/<代>/`。 */
function publish(site: Map<string, unknown>, generation = GEN, list: unknown = LIST, feed: unknown = FEED, stats: unknown = STATS, generated = '2026-12-18T00:00:00Z') {
  site.set('v2/pointer.json', { schema: 2, generation, stats: hash12(stats), generated });
  site.set(`v2/s/stats.${hash12(stats)}.json`, stats);
  site.set(`v2/g/${generation}/list.json`, list);
  site.set(`v2/g/${generation}/rules.json`, RULES);
  site.set(`v2/g/${generation}/feed.json`, feed);
  site.set(`v2/g/${generation}/text.zh.json`, TEXT.zh);
  site.set(`v2/g/${generation}/text.en.json`, TEXT.en);
}
const npmSearch = (hits: ExtensionSearchHit[] = []) => vi.fn(async () => hits);
const NONE = new Set<string>();

describe('市场列表', () => {
  it('列出这一类的包:滤掉拉黑的发布者,按请求语言取显示名与简介,补上认证、官方说明、取代、媒体地址与讨论帖', async () => {
    const github = fakeGithub();
    publish(github.raw);
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const search = npmSearch();
    const { hits, index, npm } = await market.list('world', search, new Set(['cortico-world-a']), 'en');
    expect(search).not.toHaveBeenCalled();
    expect(npm).toBeUndefined();
    expect(hits.map((h) => h.name)).toEqual(['cortico-world-a', '@scope/cortico-world-x']);
    expect(hits[0]).toEqual({
      name: 'cortico-world-a', version: '1.0.0', description: 'Reads A.', displayName: 'A', kind: 'world',
      maintainers: ['maintainer'], downloads: { total: 90, month: 30, week: 7, recent: 20, previous: 10 }, dependents: 0,
      links: { npm: 'https://www.npmjs.com/package/cortico-world-a' }, installed: true,
      author: 'Author', authors: [{ name: 'Author' }, { name: 'Helper' }], os: ['win32'],
      icon: '/api/extensions/market-file?path=a%2F0123456789abcdef.webp', screenshots: ['/api/extensions/market-file?path=a%2Ffedcba9876543210.webp'],
      screenshotColors: ['#112233'],
      summary: { tools: 2, events: 1 }, tags: ['plain', 'red', 'blue'], note: 'Official note', certified: true, official: true, isNew: true,
      supersededBy: 'cortico-world-a2', rating: { up: 3, down: 1, comments: 2, discussion: 'https://github.com/Pal-AI-Lab/cortico-extensions/discussions/7' },
    });
    expect(hits[1]).toMatchObject({ description: '', installed: false });
    expect(index).toEqual({ tags: { blue: { label: 'Blue', hint: 'Blue hint', style: 'official' }, plain: { label: 'Plain', hint: 'Plain hint' }, red: { label: 'Red', hint: 'Red hint', style: 'warning' } },
      categories: [{ id: 'games', label: 'Games', hint: 'Play', tags: ['plain'] }], newDays: 14, window: WINDOW });
    expect((await market.list('world', search, NONE, 'zh')).hits[0]).toMatchObject({ displayName: '甲', description: '读甲。' });
    expect((await market.list('world', search, NONE, 'zh-Hant')).hits[0]).toMatchObject({ displayName: 'A' });
    expect((await market.list('world', search, NONE, 'ja')).index.tags.red).toEqual({ label: '赤', hint: '赤の説明', style: 'warning' });
    // 类别按语言取名字;`other` 是客户端自己的，没有标签的读不出，都跳过
    expect((await market.list('world', search, NONE, 'ja')).index.categories).toEqual([{ id: 'games', label: 'ゲーム', hint: 'Play', tags: ['plain'] }]);
    expect((await market.list('provider', search, NONE, 'en')).hits.map((h) => h.name)).toEqual(['cortico-provider-p']);
    expect(market.blocked('cortico-world-bad', 'zh')).toBe('恶意代码');
  });

  it('指针在缓存期内只读一次;过期后代没变只读指针,变了读新的一代', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const github = fakeGithub();
      publish(github.raw);
      const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
      const reads = () => github.urls().map((url) => url.replace(`${PAGES}/v2/`, '').replace(/\?.*$/, ''));
      await Promise.all([market.list('world', npmSearch(), NONE, 'en'), market.list('world', npmSearch(), NONE, 'en')]);
      expect(reads()).toEqual(['pointer.json', ...['list', 'rules', 'feed'].map((f) => `g/${GEN}/${f}.json`), `s/stats.${hash12(STATS)}.json`, `g/${GEN}/text.en.json`]);
      await market.list('world', npmSearch(), NONE, 'en');
      expect(reads()).toHaveLength(6);
      vi.setSystemTime(Date.now() + 6 * 60_000);
      await market.list('world', npmSearch(), NONE, 'en');
      expect(reads()).toHaveLength(7);
      publish(github.raw, OTHER_GEN, { ...LIST, packages: [entry('cortico-world-new')] });
      vi.setSystemTime(Date.now() + 6 * 60_000);
      expect((await market.list('world', npmSearch(), NONE, 'en')).hits.map((h) => h.name)).toEqual(['cortico-world-new']);
    } finally { vi.useRealTimers(); }
  });

  it('只有统计变了时只重读统计文件;显示名只读用到的语言,换语言时再补', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const github = fakeGithub();
      publish(github.raw);
      const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
      const reads = () => github.urls().map((url) => url.replace(`${PAGES}/v2/`, '').replace(/\?.*$/, ''));
      await market.list('world', npmSearch(), NONE, 'zh');
      expect(reads()).not.toContain(`g/${GEN}/text.en.json`);
      const before = reads().length;
      expect((await market.list('world', npmSearch(), NONE, 'en')).hits[0]).toMatchObject({ displayName: 'A' });
      expect(reads().slice(before)).toEqual([`g/${GEN}/text.en.json`]);
      const STATS2 = { ...STATS, packages: { 'cortico-world-a': { downloads: { total: 91, month: 31, week: 8, recent: 21, previous: 10 } } } };
      publish(github.raw, GEN, LIST, FEED, STATS2);
      vi.setSystemTime(Date.now() + 6 * 60_000);
      const after = reads().length;
      const { hits } = await market.list('world', npmSearch(), NONE, 'en');
      expect(reads().slice(after)).toEqual(['pointer.json', `s/stats.${hash12(STATS2)}.json`]);
      expect(hits[0]).toMatchObject({ downloads: { total: 91 } });
      expect(hits[0]!.rating).toBeUndefined();
      expect(hits[1]!.downloads).toEqual({ total: 0, month: 0, week: 0, recent: 0, previous: 0 });
      // 缓存文件里也是新的统计,两种语言的显示名都在
      const cached = JSON.parse(readFileSync(join(dir, 'market', 'generation.json'), 'utf8'));
      expect(cached.stats.packages['cortico-world-a'].downloads.total).toBe(91);
      expect(Object.keys(cached.text).sort()).toEqual(['en', 'zh']);
    } finally { vi.useRealTimers(); }
  });

  it('缓存写不进去(磁盘满、数据目录只读)时这次读到的照常用', async () => {
    const github = fakeGithub();
    publish(github.raw);
    // 缓存目录的位置被一个文件占着,里面什么都写不进去
    writeFileSync(join(dir, 'market'), 'not a directory');
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const { hits, index } = await market.list('world', npmSearch(), NONE, 'en');
    expect(hits).toHaveLength(2);
    expect(index.stale).toBeUndefined();
    expect(index.error).toBeUndefined();
  });

  it('统计文件的内容和指针里的哈希对不上时当作读不到', async () => {
    const github = fakeGithub();
    publish(github.raw);
    github.raw.set(`v2/s/stats.${hash12(STATS)}.json`, { ...STATS, packages: {} });
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    expect((await market.list('world', npmSearch(), NONE, 'en')).index.error).toContain(`s/stats.${hash12(STATS)}.json`);
  });

  it('读到新数据后清掉 30 天没用过的缓存文件,用过的留着', async () => {
    const github = fakeGithub();
    publish(github.raw);
    const files = join(dir, 'market', 'files', 'a');
    mkdirSync(files, { recursive: true });
    const old = join(files, '0000000000000000.webp'), used = join(files, '1111111111111111.webp');
    writeFileSync(old, 'x'); writeFileSync(used, 'y');
    const long = Date.now() / 1000 - 40 * 24 * 60 * 60;
    utimesSync(old, long, long); utimesSync(used, long, long);
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    // 用到的那个刷新了时间
    expect(await market.file('a/1111111111111111.webp')).toMatchObject({ file: used });
    await market.list('world', npmSearch(), NONE, 'en');
    await vi.waitFor(() => expect(existsSync(old)).toBe(false));
    expect(existsSync(used)).toBe(true);
  });

  it('换代时旧代的文件已经没了:重读一次指针', async () => {
    const github = fakeGithub();
    publish(github.raw);
    let pointerReads = 0;
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      // 第一次读到的指针还指着没发布的一代
      if (String(input).includes('/v2/pointer.json') && pointerReads++ === 0) return new Response(JSON.stringify({ schema: 2, generation: OTHER_GEN, stats: hash12(STATS), generated: 'x' }));
      return github.fetch(input, init);
    }) as typeof globalThis.fetch;
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch });
    expect((await market.list('world', npmSearch(), NONE, 'en')).hits).toHaveLength(2);
    expect(pointerReads).toBe(2);
  });

  it('读不到时用扩展目录里缓存的那一代,index.stale 写出原因;从没读到过时改列 npm 的包', async () => {
    const github = fakeGithub();
    const fresh = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const fallback = [hit('cortico-world-npm')];
    const first = await fresh.list('world', npmSearch(fallback), NONE, 'en');
    expect(first).toEqual({ hits: fallback, index: { tags: {}, error: 'The extension market data has no pointer.json' }, npm: true });
    publish(github.raw);
    await new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch }).list('world', npmSearch(), NONE, 'en');
    github.pagesDown = true;
    const offline = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    expect(offline.blocked('cortico-world-bad', 'en')).toBe('Malicious code');
    const { hits, index } = await offline.list('world', npmSearch(), NONE, 'en');
    expect(hits.map((h) => h.name)).toEqual(['cortico-world-a', '@scope/cortico-world-x']);
    expect(index.stale).toContain('pal-ai-lab.github.io: fetch failed');
    expect(index.error).toBeUndefined();
    // 失败后续用缓存的这段时间里，后面的请求也带着原因，不会看起来像新数据
    expect((await offline.list('world', npmSearch(), NONE, 'en')).index.stale).toContain('pal-ai-lab.github.io: fetch failed');
  });

  it('格式版本不认识时当作读不到;配了源时读它,空串恢复 GitHub Pages', async () => {
    const github = fakeGithub();
    github.raw.set('v2/pointer.json', { schema: 3, generation: GEN, generated: 'x' });
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    expect((await market.list('world', npmSearch(), NONE, 'en')).index.error).toBe('pointer.json has format version 3; this Cortico reads version 2');
    publish(github.mirror);
    expect(market.setIndexBase(`${MIRROR}/`)).toEqual({ configured: MIRROR, base: MIRROR });
    expect((await market.list('world', npmSearch(), NONE, 'en')).hits).toHaveLength(2);
    expect(market.setIndexBase('')).toEqual({ configured: null, base: PAGES });
    expect(() => market.setIndexBase('ftp://mirror.example.invalid')).toThrow(LocalizedError);
  });
});

describe('站点读不到时', () => {
  const NEWER = { ...LIST, packages: [entry('cortico-world-newer')] };
  /** 把 `site` 当时的数据存成随应用带的那份 */
  const ship = async (publishTo: (site: Map<string, unknown>) => void) => {
    const github = fakeGithub();
    publishTo(github.raw);
    return (await writeMarketSnapshot(dir, { fetch: github.fetch })).file;
  };

  it('JSON 改从数据分支读,指针落到分支后其余文件不再先等站点;登录了 GitHub 时带上令牌;媒体只问站点', async () => {
    signIn();
    const github = fakeGithub();
    github.pagesDown = true;
    publish(github.branch);
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const { hits, index } = await market.list('world', npmSearch(), NONE, 'en');
    expect(hits.map((h) => h.name)).toEqual(['cortico-world-a', '@scope/cortico-world-x']);
    expect(index.stale).toBeUndefined();
    expect(github.urls().filter((url) => url.startsWith(PAGES))).toHaveLength(1);
    expect(new Set(github.authorizations)).toEqual(new Set(['Bearer tok']));
    const before = github.urls().length;
    await expect(market.file('a/1111111111111111.webp')).rejects.toThrow('pal-ai-lab.github.io: fetch failed');
    expect(github.urls().slice(before)).toEqual([`${PAGES}/v2/a/1111111111111111.webp`]);
  });

  it('站点恢复后重读指针时回到站点', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const github = fakeGithub();
      github.pagesDown = true;
      publish(github.branch);
      const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
      await market.list('world', npmSearch(), NONE, 'en');
      github.pagesDown = false;
      publish(github.raw, OTHER_GEN, NEWER);
      vi.setSystemTime(Date.now() + 6 * 60_000);
      const before = github.urls().length;
      expect((await market.list('world', npmSearch(), NONE, 'en')).hits.map((h) => h.name)).toEqual(['cortico-world-newer']);
      expect(github.urls().slice(before).every((url) => url.startsWith(PAGES))).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('从没读到过、两处都不通时用随应用带的一代:标签、拉黑与风险照常,两种语言的显示名都在,index.stale 写出两处的原因', async () => {
    const snapshotFile = await ship((site) => publish(site));
    expect(snapshotFile).toBe(join(dir, 'dist', SNAPSHOT_FILE));
    const github = fakeGithub();
    github.pagesDown = true;
    const market = new ExtensionMarket({ dir, snapshotFile, log: nullLogger(), fetch: github.fetch });
    expect(market.blocked('cortico-world-bad', 'en')).toBe('Malicious code');
    const search = npmSearch();
    const { hits, index, npm } = await market.list('world', search, NONE, 'en');
    expect(search).not.toHaveBeenCalled();
    expect(npm).toBeUndefined();
    expect(hits[0]).toMatchObject({ name: 'cortico-world-a', displayName: 'A', tags: ['plain', 'red', 'blue'] });
    expect(index.stale).toContain('pal-ai-lab.github.io: fetch failed');
    expect(index.stale).toContain('api.github.com: fetch failed');
    expect((await market.list('world', search, NONE, 'zh')).hits[0]).toMatchObject({ displayName: '甲' });
    expect(await market.risk('cortico-world-bad', 'en')).toEqual({ warnings: [], blocked: 'Malicious code' });
  });

  it('随应用带的与缓存文件里的取生成得晚的', async () => {
    const github = fakeGithub();
    publish(github.raw);
    await new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch }).list('world', npmSearch(), NONE, 'en');
    github.pagesDown = true;
    const names = async (generated: string) => {
      const snapshotFile = await ship((site) => publish(site, OTHER_GEN, NEWER, FEED, STATS, generated));
      const { hits } = await new ExtensionMarket({ dir, snapshotFile, log: nullLogger(), fetch: github.fetch }).list('world', npmSearch(), NONE, 'en');
      return hits.map((h) => h.name);
    };
    expect(await names('2026-12-19T00:00:00Z')).toEqual(['cortico-world-newer']);
    expect(await names('2026-12-17T00:00:00Z')).toEqual(['cortico-world-a', '@scope/cortico-world-x']);
  });

  it('站点回得慢时先给手上的一代并写明还没读完,读完后下一次就是新的', async () => {
    const snapshotFile = await ship((site) => publish(site));
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const github = fakeGithub();
      publish(github.raw, OTHER_GEN, NEWER);
      let open!: () => void;
      github.pagesGate = new Promise((done) => { open = done; });
      const market = new ExtensionMarket({ dir, snapshotFile, log: nullLogger(), fetch: github.fetch });
      const first = market.list('world', npmSearch(), NONE, 'en');
      await vi.advanceTimersByTimeAsync(3000);
      const { hits, index } = await first;
      expect(hits.map((h) => h.name)).toEqual(['cortico-world-a', '@scope/cortico-world-x']);
      expect(index.stale).toBe('not finished within 3 seconds; still reading in the background');
      open();
      const next = await market.list('world', npmSearch(), NONE, 'en');
      expect(next.hits.map((h) => h.name)).toEqual(['cortico-world-newer']);
      expect(next.index.stale).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });

  it('首屏文件读不全时不写随应用带的那份', async () => {
    await expect(ship((site) => { publish(site); site.delete(`v2/g/${GEN}/text.en.json`); })).rejects.toThrow('text.en.json');
    expect(existsSync(join(dir, 'dist', SNAPSHOT_FILE))).toBe(false);
  });
});

describe('安装前的风险', () => {
  it('列表里的包按合好的标签;没扫到的按粘住名单与官方覆盖;拉黑原因一并给出;一代都没读到时是 null', async () => {
    const github = fakeGithub();
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    expect(await market.risk('cortico-world-a', 'en')).toBeNull();
    publish(github.raw);
    const fresh = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    expect(await fresh.risk('cortico-world-a', 'zh')).toEqual({ warnings: [{ id: 'red', label: '红', hint: '红说明' }], note: '官方说明' });
    expect(await fresh.risk('cortico-world-fresh', 'en')).toEqual({ warnings: [{ id: 'red', label: 'Red', hint: 'Red hint' }], note: 'Fresh note' });
    expect(await fresh.risk('cortico-world-bad', 'en')).toEqual({ warnings: [], blocked: 'Malicious code' });
    expect(await fresh.risk('@scope/cortico-world-x', 'en')).toEqual({ warnings: [] });
  });
});

describe('编辑内容与媒体', () => {
  it('文字按请求语言取,媒体换成本机地址;排进头图的稿子不再进「正在发生」,各页的货架 id 换成货架,同一个货架可以在好几页', async () => {
    const github = fakeGithub();
    publish(github.raw);
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const file = (hash: string, ext = 'webp') => `/api/extensions/market-file?path=a%2F${hash}.${ext}`;
    expect(await market.feed('en')).toEqual({
      heroes: [{ id: 'hero-a', package: 'cortico-world-a', kind: 'story', eyebrow: 'guide', title: 'A', subtitle: 'Reads A', starts: '2026-12-01T00:00Z', ends: '2099-06-01T00:00Z',
        poster: file('1111111111111111'), posterColors: ['#111111', '#222222', '#333333', '#444444'], video: file('2222222222222222', 'webm'),
        article: [
          { kind: 'lede', runs: [{ text: 'Lede' }, { text: '1', note: 1 }, { text: 'x' },
            { text: 'x^2', math: { t: 'math', c: [{ t: 'msup', a: { class: 'tml-x', style: 'color:#ff0000;padding:1em', mathvariant: 'normal' }, c: [{ t: 'mi', c: ['x'] }, { t: 'mn', c: ['2'] }] }] } },
            { text: 'y' }] }, { kind: 'image', src: file('3333333333333333'), caption: 'Figure', color: '#334455' },
          { kind: 'steps', start: 3, items: [{ runs: [{ text: 'One' }] }] }, { kind: 'list', items: [{ runs: [{ text: 'Dot' }], checked: true }] },
          { kind: 'table', head: [[{ text: 'Item' }], [{ text: 'Price' }]], align: [null, 'right'], rows: [[[{ text: 'A' }], [{ text: 'Free' }]]] },
          { kind: 'rule' }, { kind: 'math', tex: 'a', math: { t: 'math', a: { display: 'block' }, c: [{ t: 'mi', c: ['a'] }] } }, { kind: 'notes', items: [{ runs: [{ text: 'Note', href: 'https://example.com' }] }] },
        ] }],
      stories: [{ id: 'event-a', package: 'cortico-world-a', kind: 'event', starts: '2026-12-10T00:00Z', ends: '2099-01-01T00:00Z', title: 'Event', body: 'Body', cover: file('4444444444444444'), article: [{ kind: 'p', runs: [{ text: 'Para' }] }] }],
      pages: {
        discover: [{ id: 'now', type: 'happening' }, { id: 'set', type: 'collection', title: 'Set', subtitle: 'Sub', packages: ['cortico-world-a'], style: 'tiles' }, { id: 'hot', type: 'chart', chart: 'hot', style: 'ranked' }],
        'category:game': [{ id: 'set', type: 'collection', title: 'Set', subtitle: 'Sub', packages: ['cortico-world-a'], style: 'tiles' }],
      },
    });
    expect((await market.feed('zh-Hant')).stories[0]).toMatchObject({ title: '活动', body: '正文' });
  });

  it('以后加的东西旧版本读得下去:认不出的块、货架与字段跳过,货架有 fallback 时换成它,读不出的稿子只丢那一篇', async () => {
    const github = fakeGithub();
    const future = {
      ...FEED,
      futureField: { anything: true },
      posts: [
        ...FEED.posts.map((p) => ({ ...p, mood: 'new field' })),
        { id: 'broken', package: 'cortico-world-a' },
        { id: 'poll', package: 'cortico-world-a', kind: 'poll', starts: '2026-12-11', cover: 'a/5555555555555555.webp',
          text: { zh: { title: '投票', summary: '选', article: [{ kind: 'video', src: 'a/x.webm' }, { kind: 'p', runs: [{ text: '段' }] }, { kind: 'p' }] }, en: { title: 'Poll', summary: 'Pick', article: [{ kind: 'p', runs: [{ text: 'Para' }] }] } } },
      ],
      shelves: {
        ...FEED.shelves,
        spotlight: { type: 'spotlight', package: 'cortico-world-a', fallback: 'set' },
        carousel: { type: 'carousel' },
        games: { type: 'packages', title: bi('游戏', 'Games'), query: { category: 'game', tags: ['game'], sort: 'rising', limit: 99, near: 'me' } },
        empty: { type: 'collection', title: bi('空', 'Empty'), packages: [], fallback: 'rated' },
        rated: { type: 'chart', chart: 'rated' },
        events: { type: 'happening', kinds: ['event', 'update', 'poll'], title: bi('活动', 'Events'), tint: '#3F7CFF', color: '#2457D6' },
        odd: { type: 'chart', chart: 'hot', tint: 'red', color: 'blue', subtitle: { zh: '只有中文' } },
        newest: { type: 'chart', chart: 'new' },
      },
      layout: {
        heroes: ['hero-a'],
        pages: {
          discover: ['spotlight', 'carousel', 'games', 'empty', 'events', 'odd', 'missing', 42, 'constructor'],
          'category:game': ['newest'],
        },
      },
    };
    publish(github.raw, GEN, LIST, future);
    const feed = await new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch }).feed('en');
    expect(feed.stories.map((s) => [s.id, s.kind])).toEqual([['event-a', 'event'], ['poll', 'story']]);
    expect(feed.stories[1]!.article).toEqual([{ kind: 'p', runs: [{ text: 'Para' }] }]);
    expect((await new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch }).feed('zh')).stories[1]!.article).toEqual([{ kind: 'p', runs: [{ text: '段' }] }]);
    expect(feed.pages).toEqual({
      discover: [
        { id: 'set', type: 'collection', title: 'Set', subtitle: 'Sub', packages: ['cortico-world-a'], style: 'tiles' },
        { id: 'games', type: 'packages', title: 'Games', style: 'lockups', query: { category: 'game', tags: ['game'], sort: 'rising', limit: 30 } },
        { id: 'rated', type: 'chart', chart: 'rated', style: 'ranked' },
        { id: 'events', type: 'happening', kinds: ['event'], title: 'Events', tint: '#3f7cff', color: '#2457d6' },
        { id: 'odd', type: 'chart', chart: 'hot', style: 'ranked' },
      ],
      'category:game': [{ id: 'newest', type: 'chart', chart: 'new', style: 'ranked' }],
    });
  });

  it('只给上线时间里的稿子(断网时缓存里的旧一代也一样),精确到分钟;头图都下架时 heroes 为空,页面用内置兜底', async () => {
    const github = fakeGithub();
    publish(github.raw, GEN, LIST, {
      ...FEED,
      posts: [{ ...FEED.posts[0], ends: '2027-01-01T00:00Z' }, { ...FEED.posts[1], ends: '2027-01-15T08:30Z' }, { ...FEED.posts[0], ends: '2027-01-01T00:00Z', id: 'later', starts: '2026-12-18T12:01Z' }],
    });
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const now = await market.feed('en', new Date('2026-12-18T12:00:00Z'));
    expect(now.heroes.map((h) => h.id)).toEqual(['hero-a']);
    expect(now.stories.map((s) => s.id)).toEqual(['event-a']);
    expect((await market.feed('en', new Date('2026-12-18T12:01:00Z'))).stories.map((s) => s.id)).toEqual(['event-a', 'later']);
    expect((await market.feed('en', new Date('2027-01-15T08:29:00Z'))).heroes.map((h) => h.id)).toEqual(['hero-a']);
    const later = await market.feed('en', new Date('2027-01-15T08:30:00Z'));
    expect(later.heroes).toEqual([]);
    expect(later.stories).toEqual([]);
  });

  it('不挂扩展的稿子带作者名与头像、没有 package;缺作者时只丢那一篇;正文里不是 https 的链接只留文字,读不出的块跳过,引用与列表可以嵌套', async () => {
    const github = fakeGithub();
    const article = [
      { kind: 'p', runs: [{ text: 'See ' }, { text: 'docs', href: 'https://example.com/d', strong: true }, { text: ' now\nnext', em: true, del: true, code: true }] },
      { kind: 'p', runs: [{ text: 'Bad', href: 'http://example.com' }] },
      { kind: 'p', text: 'Old shape' },
      { kind: 'quote', blocks: [{ kind: 'quote', blocks: [{ kind: 'p', runs: [{ text: 'Deep' }] }] }, { kind: 'video' }] },
      { kind: 'list', items: [{ runs: [{ text: 'One', href: 'https://example.com/1' }], blocks: [{ kind: 'steps', items: [{ runs: [{ text: 'Sub' }] }] }] }, { runs: [{ text: 'Two' }] }] },
      { kind: 'list', items: [{ runs: [{ text: 'Fine' }] }, 'not an item'] },
      { kind: 'h', level: 9, runs: [{ text: 'Heading' }] },
    ];
    const text = (title: string) => ({ title, summary: 'S', article });
    publish(github.raw, GEN, LIST, {
      ...FEED,
      posts: [
        { id: 'guide', author: { name: 'Market team', avatar: 'a/6666666666666666.webp' }, kind: 'story', starts: '2026-12-01T00:00Z', cover: 'a/1111111111111111.webp', text: { zh: text('指南'), en: text('Guide') } },
        { id: 'nobody', kind: 'story', starts: '2026-12-01T00:00Z', cover: 'a/1111111111111111.webp', text: { zh: text('无'), en: text('None') } },
      ],
      layout: { heroes: ['guide'] },
    });
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const feed = await market.feed('en', new Date('2026-12-18T12:00:00Z'));
    expect(feed.stories).toEqual([]);
    expect(feed.heroes).toHaveLength(1);
    const hero = feed.heroes[0]!;
    expect(hero.package).toBeUndefined();
    expect(hero.author).toEqual({ name: 'Market team', avatar: '/api/extensions/market-file?path=a%2F6666666666666666.webp' });
    expect(hero.article).toEqual([
      article[0],
      { kind: 'p', runs: [{ text: 'Bad' }] },
      { kind: 'quote', blocks: [{ kind: 'quote', blocks: [{ kind: 'p', runs: [{ text: 'Deep' }] }] }] },
      article[4],
      { kind: 'h', level: 2, runs: [{ text: 'Heading' }] },
    ]);
  });

  it('没有布局时不给 pages,页面用默认顺序;头图也就没有', async () => {
    const github = fakeGithub();
    const { layout: _layout, ...bare } = FEED;
    publish(github.raw, GEN, LIST, bare);
    const feed = await new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch }).feed('en');
    expect(feed.pages).toBeUndefined();
    expect(feed.heroes).toEqual([]);
    expect(feed.stories.map((s) => s.id)).toEqual(['event-a', 'hero-a']);
  });

  it('媒体文件读一次存进缓存目录,之后不再问源;路径不合格式 400,源上没有 null', async () => {
    const github = fakeGithub();
    const pixels = `a/${sha('pixels').slice(0, 16)}.webp`;
    github.raw.set(`v2/${pixels}`, 'pixels');
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const got = await market.file(pixels);
    expect(got?.type).toBe('image/webp');
    const cached = (got as { file: string }).file;
    expect(readFileSync(cached, 'utf8')).toBe(JSON.stringify('pixels'));
    github.pagesDown = true;
    expect(await market.file(pixels)).toEqual({ file: cached, type: 'image/webp' });
    github.pagesDown = false;
    expect(await market.file('a/ffffffffffffffff.webm')).toBeNull();
    expect(await statusOf(market.file('../secret.json'))).toBe(400);
    expect(await statusOf(market.file('a/0123456789abcdef.exe'))).toBe(400);
  });

  it('媒体文件存不进缓存(数据目录只读)时照样给出下载到的内容', async () => {
    const github = fakeGithub();
    const pixels = `a/${sha('pixels').slice(0, 16)}.webp`;
    github.raw.set(`v2/${pixels}`, 'pixels');
    writeFileSync(join(dir, 'market'), 'not a directory');
    const got = await new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch }).file(pixels);
    expect(got && 'body' in got ? got.body.toString('utf8') : undefined).toBe(JSON.stringify('pixels'));
  });

  it('内容和文件名的哈希对不上(镜像回了错误页、被截断)时 502,不存进缓存', async () => {
    const github = fakeGithub();
    github.raw.set('v2/a/0123456789abcdef.webp', '<html>error</html>');
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    expect(await statusOf(market.file('a/0123456789abcdef.webp'))).toBe(502);
    expect(existsSync(join(dir, 'market', 'files', 'a', '0123456789abcdef.webp'))).toBe(false);
  });
});

describe('包详情', () => {
  const detail = (version: string): ExtensionPackageDetail => ({
    name: '@scope/cortico-world-x', version, description: '读甲。', versionCount: 2, history: [], warnings: [], dependencies: [], maintainers: [], links: {}, installed: false,
  });
  const DETAIL_FILE = {
    schema: 2, version: '1.0.0', displayName: '甲', locales: { en: { displayName: 'A', description: 'Reads A.' } },
    describe: {
      tools: [
        { name: 'x_read', description: 'Read x.', parameters: { type: 'object' }, tags: ['read'], summary: bi('读 x', 'Reads x') },
        { name: 'x_broken', tags: [] },
      ],
      events: [{ type: 'x.message', description: bi('来消息', 'A message arrived'), trigger: 'wake' }],
      prompts: [{ key: 'worlds.x.envPrompt', title: 'X', role: 'envPrompt', content: '你在 X 上。' }],
    },
    changelog: { '1.0.0': '- 第一版', '0.9.0': '- 预览' },
    changelogUrl: 'https://unpkg.com/@scope/cortico-world-x@1.0.0/CHANGELOG.md',
  };

  const withDetail = (file: unknown) => ({ ...LIST, packages: LIST.packages.map((p) => p.name === '@scope/cortico-world-x' ? { ...p, detail: hash12(file) } : p) });

  it('按列表里的哈希读详情文件并缓存,合进按请求语言取好的自描述与更新日志,缺字段的工具丢掉', async () => {
    const github = fakeGithub();
    publish(github.raw, GEN, withDetail(DETAIL_FILE));
    github.raw.set(`v2/d/@scope__cortico-world-x.${hash12(DETAIL_FILE)}.json`, DETAIL_FILE);
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const merged = await market.mergePackage('@scope/cortico-world-x', Promise.resolve(detail('1.0.0')), 'en');
    expect(merged).toMatchObject({ displayName: 'A', description: 'Reads A.', changelog: DETAIL_FILE.changelog, changelogUrl: DETAIL_FILE.changelogUrl });
    expect(merged.describe).toEqual({
      tools: [{ name: 'x_read', description: 'Read x.', summary: 'Reads x', tags: ['read'] }],
      events: [{ type: 'x.message', description: 'A message arrived' }],
      prompts: [{ key: 'worlds.x.envPrompt', title: 'X', role: 'envPrompt', content: '你在 X 上。' }],
    });
    github.raw.delete(`v2/d/@scope__cortico-world-x.${hash12(DETAIL_FILE)}.json`);
    expect((await market.mergePackage('@scope/cortico-world-x', Promise.resolve(detail('1.0.0')), 'zh')).describe?.events).toEqual([{ type: 'x.message', description: '来消息' }]);
  });

  it('详情是别的版本时只合更新日志;列表里没有这个包时详情原样返回', async () => {
    const github = fakeGithub();
    publish(github.raw, GEN, withDetail(DETAIL_FILE));
    github.raw.set(`v2/d/@scope__cortico-world-x.${hash12(DETAIL_FILE)}.json`, DETAIL_FILE);
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const older = await market.mergePackage('@scope/cortico-world-x', Promise.resolve(detail('0.9.0')), 'en');
    expect(older).toEqual({ ...detail('0.9.0'), changelog: DETAIL_FILE.changelog, changelogUrl: DETAIL_FILE.changelogUrl });
    const unlisted = { ...detail('1.0.0'), name: 'cortico-world-y' };
    expect(await market.mergePackage('cortico-world-y', Promise.resolve(unlisted), 'en')).toEqual(unlisted);
  });

  it('刚换代、手里那一代的详情文件在站上已经删了:重读指针按新的一代找', async () => {
    const github = fakeGithub();
    const OLD = { ...DETAIL_FILE, version: '0.9.0' };
    publish(github.raw, GEN, withDetail(OLD));
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    await market.list('world', npmSearch(), NONE, 'en');
    // 部署换了整站:旧一代与它的详情都没了
    github.raw.clear();
    publish(github.raw, OTHER_GEN, withDetail(DETAIL_FILE));
    github.raw.set(`v2/d/@scope__cortico-world-x.${hash12(DETAIL_FILE)}.json`, DETAIL_FILE);
    expect(await market.mergePackage('@scope/cortico-world-x', Promise.resolve(detail('1.0.0')), 'en')).toMatchObject({ displayName: 'A', changelog: DETAIL_FILE.changelog });
  });

  it('缓存里写坏的详情文件当作没有,重新下载', async () => {
    const github = fakeGithub();
    publish(github.raw, GEN, withDetail(DETAIL_FILE));
    github.raw.set(`v2/d/@scope__cortico-world-x.${hash12(DETAIL_FILE)}.json`, DETAIL_FILE);
    const cached = join(dir, 'market', 'files', 'd', `@scope__cortico-world-x.${hash12(DETAIL_FILE)}.json`);
    mkdirSync(join(dir, 'market', 'files', 'd'), { recursive: true });
    writeFileSync(cached, '{"schema":2,"vers');
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    expect(await market.mergePackage('@scope/cortico-world-x', Promise.resolve(detail('1.0.0')), 'en')).toMatchObject({ displayName: 'A' });
    expect(JSON.parse(readFileSync(cached, 'utf8'))).toEqual(DETAIL_FILE);
  });
});

describe('GitHub 账号', () => {
  it('设备码登录:后台等到授权后写下令牌,账号可读;退出删掉令牌', async () => {
    const github = fakeGithub();
    github.pollsBeforeGrant = 2;
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    expect(market.account()).toEqual({});
    expect(await market.login()).toEqual({ userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 0 });
    await vi.waitFor(() => expect(market.account()).toEqual({ login: 'me', avatar: 'https://avatars.example.invalid/me' }));
    expect(JSON.parse(readFileSync(join(dir, GITHUB_TOKEN_FILE), 'utf8')).token).toBe('tok');
    market.logout();
    expect(existsSync(join(dir, GITHUB_TOKEN_FILE))).toBe(false);
    expect(market.account()).toEqual({});
  });
});

describe('投票', () => {
  it('没登录 428;包没有讨论帖 409', async () => {
    const github = fakeGithub();
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    expect(await statusOf(market.vote('cortico-world-a', 'up'))).toBe(428);
    signIn();
    expect(await statusOf(market.vote('cortico-world-a', 'up'))).toBe(409);
  });

  it('改票先撤掉另一种再加上要的那种;撤回只撤自己的', async () => {
    const github = fakeGithub();
    const d = github.addDiscussion('cortico-world-a', 7);
    d.reactions.THUMBS_DOWN!.add('me');
    d.reactions.THUMBS_UP!.add('someone');
    signIn();
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    expect(await market.vote('cortico-world-a', 'up')).toEqual({ up: 2, down: 0, comments: 0, discussion: 'https://github.com/d/7', mine: 'up' });
    expect(github.calls).toEqual(['remove THUMBS_DOWN', 'add THUMBS_UP']);
    expect(await market.vote('cortico-world-a', null)).toEqual({ up: 1, down: 0, comments: 0, discussion: 'https://github.com/d/7' });
  });
});

describe('评论', () => {
  const comment = (i: number): ExtensionComment => ({ id: `s${i}`, author: 'u', body: `#${i}`, createdAt: '2026-10-01T00:00:00Z' });

  it('没登录读快照,一页 5 条,next 指向下一页', async () => {
    const github = fakeGithub();
    const snapshot = { schema: 2, discussion: 'https://github.com/Pal-AI-Lab/cortico-extensions/discussions/9', comments: Array.from({ length: 7 }, (_, i) => comment(i)) };
    publish(github.raw, GEN, { ...LIST, packages: [entry('@scope/cortico-world-x')] }, FEED, { ...STATS, packages: { '@scope/cortico-world-x': { comments: hash12(snapshot) } } });
    github.raw.set(`v2/c/@scope__cortico-world-x.${hash12(snapshot)}.json`, snapshot);
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const first = await market.comments('@scope/cortico-world-x', undefined);
    expect(first).toMatchObject({ total: 7, pageSize: COMMENTS_PAGE_SIZE, next: '5', discussion: 'https://github.com/Pal-AI-Lab/cortico-extensions/discussions/9' });
    expect(first.comments.map((c) => c.id)).toEqual(['s0', 's1', 's2', 's3', 's4']);
    const second = await market.comments('@scope/cortico-world-x', first.next);
    expect(second.comments.map((c) => c.id)).toEqual(['s5', 's6']);
    expect(second.next).toBeUndefined();
    expect(await market.comments('cortico-world-none', undefined)).toEqual({ comments: [], total: 0, pageSize: COMMENTS_PAGE_SIZE });
  });

  it('登录后实时读:新的在前、隐藏的不列;回复挂在顶层评论下', async () => {
    const github = fakeGithub();
    const d = github.addDiscussion('cortico-world-a', 7);
    for (let i = 0; i < 6; i++) d.comments.push({ ...comment(i), id: `t${i}`, replies: [] });
    d.comments[4]!.minimized = true;
    signIn();
    const market = new ExtensionMarket({ dir, log: nullLogger(), fetch: github.fetch });
    const posted = await market.comment('cortico-world-a', 'reply', 't5');
    expect(github.calls).toEqual(['comment t5']);
    const first = await market.comments('cortico-world-a', undefined);
    expect(first.comments.map((c) => c.id)).toEqual(['t5', 't3', 't2', 't1']);
    // The hidden one counts toward total and takes its place on its page: two pages, as total / pageSize says.
    expect(first).toMatchObject({ total: 6, pageSize: COMMENTS_PAGE_SIZE });
    expect(first.comments[0]!.replies).toEqual([posted]);
    const second = await market.comments('cortico-world-a', first.next);
    expect(second.comments.map((c) => c.id)).toEqual(['t0']);
    expect(second.next).toBeUndefined();
  });
});
