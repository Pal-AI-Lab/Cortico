/**
 * 扩展市场的数据与讨论区,都来自索引仓 Pal-AI-Lab/cortico-extensions,文件格式以那里的 DESIGN.md 为准。
 * 市场数据读 Action 部署到 GitHub Pages 的 `v2/` 站点(可换成镜像),读到的存进扩展目录,读不到时用缓存。
 * 投票与评论用 GitHub App「Cortico Extension Market」的用户令牌
 * 调 GraphQL;令牌由设备码登录取得,存在扩展目录的 github-token.json,App 设置里关了令牌过期。
 * 没登录时评论读 Action 发布的评论快照:App 私钥不随 Cortico 分发,匿名读不了 Discussions。
 */

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { readdir, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LocalizedError, pick, type Language, type LanguageTable } from '../core/language.ts';
import type { Logger, ToolTag } from '../core/types.ts';
import { fetchFailure, PACKAGE_NAME } from '../extensions.ts';
import type { ProviderAuth, ProviderDescribe } from '../providers/base.ts';
import type {
  ExtensionAuthor,
  ExtensionComment,
  ExtensionCommentPage,
  ExtensionDescribe,
  ExtensionPackageDetail,
  ExtensionRating,
  ExtensionSearchHit,
  ExtensionSummary,
  GithubAccount,
  ExtensionRisk,
  GithubDeviceCode,
  MarketArticleBlock,
  MarketCategory,
  MarketFeed,
  MarketShelf,
  MarketShelfStyle,
  MarketTextRun,
  MarketListItem,
  MarketMathNode,
  MarketIndex,
  MarketFile,
  MarketIndexBase,
  MarketTag,
} from '../web/server.ts';
import { authorLanguage, type ExtensionKind } from './manifest.ts';
import { text } from './strings.ts';
import { readTextFile } from '../core/util.ts';

const REPO_OWNER = 'Pal-AI-Lab';
const REPO_NAME = 'cortico-extensions';
/** 索引仓 main 上文件的 raw 地址前缀;`fetchIndexFile` 先问它(给作者的 `check:extension` 读 `index.json` 词表用)。 */
const RAW_BASE = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/main`;
const CONTENTS_API = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents`;
/** 每个包一帖的讨论区分类;Announcement 格式,只有维护者(Action)能开帖。 */
const DISCUSSION_CATEGORY = 'extensions';
const GITHUB_APP_CLIENT_ID = 'Iv23lidZhJ2BMvVFLsl0';
export const GITHUB_TOKEN_FILE = 'github-token.json';
/** 扩展页配的源:`{ "indexBase": "<地址>" }`,换掉 GitHub Pages(比如镜像站)。 */
const SETTINGS_FILE = 'market.json';
/**
 * 市场数据的发布站:索引仓的 Action 生成、部署到 GitHub Pages,站点下的 `v2/` 是这一版格式,见索引仓 DESIGN.md「v2 数据分发」。
 */
const PAGES_BASE = `https://${REPO_OWNER.toLowerCase()}.github.io/${REPO_NAME}`;
/** 发布站连不上时读 JSON 的另一处:索引仓的这条分支,目录结构与站点相同,没有媒体;经 contents API 读。 */
const DATA_BRANCH = 'market-data';
/** 随应用带的一代在仓根 `dist/` 下的文件名,`scripts/market-snapshot.ts` 在打包时生成。 */
export const SNAPSHOT_FILE = 'market-snapshot.json';
/** 扩展目录下的缓存:最近一次读到的一代(`generation.json`)与按内容命名的详情、评论快照与媒体(`files/`)。 */
const CACHE_DIR = 'market';
const GENERATION_CACHE_FILE = `${CACHE_DIR}/generation.json`;
/**
 * `files/` 里 30 天没用过的文件删掉(用到时刷新修改时间,一天最多刷一次)。读到新数据后清,一个进程一天最多清一次;
 * 删掉的下次用到时重新下载。
 */
const CACHE_UNUSED_MS = 30 * 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** 本机认得的市场数据格式版本。 */
const SCHEMA = 2;
/** 指针隔 5 分钟重读;读时带上时间参数,绕过 GitHub Pages 前面 10 分钟的 CDN 缓存。 */
const POINTER_CACHE_MS = 5 * 60_000;
/** 首屏文件从站点读的期限;到期改问 contents API。 */
const SITE_TIMEOUT_MS = 8000;
/**
 * 手上有上次读到的数据时,市场列表最多等新数据这么久,到时先用手上的,新数据读完供下次用。
 * 与 npm 下载统计的期限同一个值(`src/extensions.ts` 的 DOWNLOADS_TIMEOUT_MS):搜索本来就等它。
 */
const REFRESH_WAIT_MS = 3000;
/** 媒体文件的路径:按内容哈希命名,扩展名决定类型。 */
const MEDIA_PATH = /^a\/[0-9a-f]{16}\.(webp|webm|svg|png|jpg|jpeg)$/;
const MEDIA_TYPES: Record<string, string> = { webp: 'image/webp', webm: 'video/webm', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
/** `fetchIndexFile` 先问的 raw 与两种读法最后问的 contents API 的期限;contents API 是最后一处,多给 2 秒。 */
const RAW_TIMEOUT_MS = 3000;
const API_TIMEOUT_MS = 5000;
/** 评论一页最多几条顶层评论;每页都随 `pageSize` 回给前端,前端拿它和 `total` 算出一共几页。 */
export const COMMENTS_PAGE_SIZE = 5;
/** GitHub GraphQL 一页最多 100 条:每条评论的回复只取前 100 条,评分的评论数只数前 100 条评论下的回复。 */
const GRAPHQL_PAGE_MAX = 100;

/** 索引里官方写的文字:zh、en 必有,其余界面语言可缺,缺的按 `pick` 回退。 */
type IndexText = LanguageTable<string>;

/**
 * `pointer.json`:当前这一代的目录名与统计文件 `s/stats.<哈希>.json` 的哈希。很小,按 `POINTER_CACHE_MS` 重读;
 * 其余文件按内容命名,读到就不再变。
 */
interface PointerFile { schema: number; generation: string; stats: string; generated: string }

/**
 * 统计文件:几乎每次同步都变的下载量、评分与评论快照的哈希,不算进一代;只有它变时只重读它(gzip 后十几 KB)。
 * 按包名查;列表里有、这里没有的包下载量当 0。
 */
interface StatsFile {
  schema: number;
  window: TrendWindow;
  packages: Record<string, {
    downloads?: ExtensionSearchHit['downloads'];
    rating?: { up: number; down: number; comments: number; discussion: number };
    /** 评论快照 `c/<文件名>.<哈希>.json` 的哈希;没有评论时缺席 */
    comments?: string;
  }>;
}

/** `g/<代>/rules.json`:`index.json` 里客户端要的部分(词表、官方账号、认证、新品天数、拉黑、覆盖)与粘住名单。 */
interface RulesFile {
  schema: number;
  official: { maintainers: string[]; githubOwners: string[] };
  tags: Record<string, { style?: MarketTag['style']; label: IndexText; hint: IndexText }>;
  /** 市场的类别，按显示顺序:带其中任一个标签的包就在这个类别里 */
  categories?: Record<string, { tags: string[]; label: IndexText; hint: IndexText }>;
  certified?: string[];
  newDays?: number;
  blocked?: { packages?: Record<string, IndexText>; publishers?: Record<string, IndexText> };
  overrides?: Record<string, { addTags?: string[]; removeTags?: string[]; note?: IndexText; supersededBy?: string }>;
  /** 任一版本声明过的警示标签 */
  sticky?: Record<string, string[]>;
}

/** 榜单的统计窗口:最近一段与再往前一段,UTC 日期,含两端。 */
interface TrendWindow { from: string; to: string; previousFrom: string; previousTo: string }

/** `g/<代>/list.json` 里的一个包:卡片、筛选与排名要的字段,不分语言。拉黑的包 Action 已滤掉。 */
interface ListEntry {
  name: string;
  kind: 'world' | 'provider' | 'bot';
  version: string;
  authors?: ExtensionAuthor[];
  maintainers?: string[];
  license?: string;
  keywords?: string[];
  os?: string[];
  created?: string;
  published?: string;
  deprecated?: string;
  official?: boolean;
  isNew?: boolean;
  /** Action 合好的标签,按词表顺序 */
  tags?: string[];
  /** 相对 v2/ 的媒体路径 `a/<哈希>.<扩展名>` */
  icon?: string;
  screenshots?: string[];
  screenshotColors?: unknown;
  summary?: ExtensionSummary;
  /** 详情文件 `d/<文件名>.<哈希>.json` 的哈希 */
  detail: string;
}

interface ListFile { schema: number; packages: ListEntry[] }

/** `g/<代>/text.<zh|en>.json`:按作者语言取好的显示名与简介。 */
interface TextFile { schema: number; packages: Record<string, { displayName?: string; description?: string }> }

type Locale = { displayName?: string; description?: string };

/**
 * `g/<代>/feed.json`:发现页的编辑内容,Action 校验过;媒体是相对 v2/ 的路径。
 * 往后加字段、块与货架类型都不换格式版本:这里只取认得的,认不出的块与货架跳过(货架有 `fallback` 时换成它),
 * 一条读不出的稿子或货架只丢那一条。所以这些类型都按「可能是任何东西」来读。
 */
interface FeedFile {
  schema: number;
  posts?: unknown[];
  /** 页面用到的货架,id → 货架(连同它们的 fallback) */
  shelves?: Record<string, unknown>;
  /** `pages` 是各页从上到下的货架 id */
  layout?: { heroes?: unknown[]; pages?: Record<string, unknown> };
}

/** 一篇稿子在 feed.json 里的样子;`text` 按语言,zh 与 en 必有。 */
interface FeedPost {
  id: string;
  package?: string;
  author?: { name?: unknown; avatar?: unknown };
  coverColors?: unknown;
  kind: string;
  starts: string;
  ends?: string;
  cover: string;
  video?: string;
  /** 编辑挂的眉题类型 */
  eyebrow?: string;
  text: LanguageTable<{ title: string; summary: string; article: unknown[] }>;
}

/**
 * 一代的首屏文件加当时的统计。显示名与简介只取用到的语言(`text`),换语言时再补另一份。
 */
interface Generation { pointer: PointerFile; list: ListFile; rules: RulesFile; feed: FeedFile; stats: StatsFile; text: Partial<Record<'zh' | 'en', TextFile>> }

const NO_DOWNLOADS: ExtensionSearchHit['downloads'] = { total: 0, month: 0, week: 0, recent: 0, previous: 0 };

/** `d/<文件名>.<哈希>.json`:打开详情才取。字段对应 `version` 版。 */
interface DetailFile {
  schema: number;
  version: string;
  locales?: { zh?: Locale; en?: Locale };
  displayName?: string;
  description?: string;
  /** 自描述文件原文 */
  describe?: unknown;
  /** 版本号 → 这一版的更新说明 */
  changelog?: Record<string, string>;
  changelogUrl?: string;
}

/** `c/<文件名>.<哈希>.json`:一个包讨论帖的评论快照,新的在前,回复旧的在前;`id` 是 GraphQL 节点 id。 */
interface CommentsSnapshot {
  schema: number;
  /** 讨论帖的完整地址。 */
  discussion: string;
  comments: ExtensionComment[];
}

interface TokenFile { token: string; login: string; avatar?: string }

interface GraphqlComment {
  id: string;
  body: string;
  createdAt: string;
  isMinimized: boolean;
  author: { login: string; avatarUrl?: string } | null;
}

const COMMENT_FIELDS = 'id body createdAt isMinimized author { login avatarUrl }';
const RATING_FIELDS = `url reactionGroups { content viewerHasReacted reactors { totalCount } }
  comments(first: ${GRAPHQL_PAGE_MAX}) { totalCount nodes { replies { totalCount } } }`;
const REACTIONS = { up: 'THUMBS_UP', down: 'THUMBS_DOWN' } as const;

interface GraphqlRating {
  url: string;
  reactionGroups: Array<{ content: string; viewerHasReacted: boolean; reactors: { totalCount: number } }>;
  comments: { totalCount: number; nodes: Array<{ replies: { totalCount: number } }> };
}

function marketError(message: (t: ReturnType<typeof text>) => string, status: number): LocalizedError {
  return new LocalizedError((language) => message(text(language)), status);
}

const discussionUrl = (num: number) => `https://github.com/${REPO_OWNER}/${REPO_NAME}/discussions/${num}`;
/** 读市场数据与包里文件时按「可能是任何东西」来读:对象、对象数组、文字数组,不合的丢掉。 */
type Item = Record<string, unknown>;
const isItem = (value: unknown): value is Item => !!value && typeof value === 'object' && !Array.isArray(value);
const items = (value: unknown): Item[] => Array.isArray(value) ? value.filter(isItem) : [];
const strings = <T extends string = string>(value: unknown): T[] => Array.isArray(value) ? value.filter((v): v is T => typeof v === 'string') : [];
/** 颜色 `#rrggbb`(图片的底色、货架的底色),换成小写;别的写法不认。 */
const color = (v: unknown): string | undefined => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : undefined);
/** 封面的 2×2 底色(左上、右上、左下、右下);不是四个颜色时不给。 */
const colorGrid = (v: unknown): string[] | undefined => {
  const out = Array.isArray(v) ? v.map(color).filter((c): c is string => !!c) : [];
  return out.length === 4 ? out : undefined;
};
/** 媒体文件经本机服务端取(`ExtensionMarket.file`):换源、缓存都在服务端,页面只认这一个地址。 */
const mediaUrl = (path: string) => `/api/extensions/market-file?path=${encodeURIComponent(path)}`;
/** 稿子取好语言后的样子;`video` 只给头图用。 */
type MarketFeedPost = MarketFeed['stories'][number] & { video?: string };

/** feed.json 里的一篇稿子按语言取好;缺必需的字段时 null。 */
function readPost(p: FeedPost, language: Language): MarketFeedPost | null {
  if (typeof p?.id !== 'string' || typeof p.cover !== 'string' || !p.text?.zh || !p.text?.en) return null;
  // 挂扩展的署名用扩展;不挂的要有作者的名字与头像
  const author = typeof p.package === 'string' ? undefined
    : typeof p.author?.name === 'string' && typeof p.author.avatar === 'string' ? { name: p.author.name, avatar: mediaUrl(p.author.avatar) } : null;
  if (author === null) return null;
  const t = pick(language, p.text);
  if (typeof t?.title !== 'string' || typeof t.summary !== 'string') return null;
  const coverColors = colorGrid(p.coverColors);
  return {
    id: p.id, ...(author ? { author } : { package: p.package! }), kind: p.kind === 'event' ? 'event' : 'story', title: t.title, body: t.summary,
    ...(typeof p.starts === 'string' ? { starts: p.starts } : {}),
    ...(typeof p.ends === 'string' ? { ends: p.ends } : {}),
    cover: mediaUrl(p.cover),
    ...(coverColors ? { coverColors } : {}),
    ...(typeof p.video === 'string' ? { video: mediaUrl(p.video) } : {}),
    ...(typeof p.eyebrow === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(p.eyebrow) ? { eyebrow: p.eyebrow } : {}),
    article: readBlocks(t.article, 0),
  };
}

/** 引用与列表最多套几层;再深的不显示。 */
const MAX_BLOCK_DEPTH = 8;
const ALIGNS = ['left', 'center', 'right'] as const;

/** 一段文字的各截;有一截读不出时整段不显示(undefined)。链接只认 https,别的去掉链接留文字。 */
function readRuns(raw: unknown): MarketTextRun[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: MarketTextRun[] = [];
  for (const r of raw) {
    if (!isItem(r) || typeof r.text !== 'string') return undefined;
    // 公式读不出时只丢公式，页面显示 TeX 源码
    const math = r.math === undefined ? undefined : readMath(r.math);
    out.push({
      text: r.text,
      ...(typeof r.href === 'string' && /^https:\/\//.test(r.href) ? { href: r.href } : {}),
      ...(r.strong === true ? { strong: true as const } : {}), ...(r.em === true ? { em: true as const } : {}),
      ...(r.del === true ? { del: true as const } : {}), ...(r.code === true ? { code: true as const } : {}),
      ...(Number.isInteger(r.note) && (r.note as number) >= 1 && (r.note as number) <= 99 ? { note: r.note as number } : {}),
      ...(math ? { math } : {}),
    });
  }
  return out;
}

// 公式的 MathML 树:和索引仓 scripts/math.mjs 同一份白名单。认不出的元素让整个公式不给(页面显示 TeX 源码),
// 认不出的属性、类名与样式去掉;样式的值里不许有括号、引号与 url,读不到外面的东西。
const MATH_ELEMENTS = new Set([
  'math', 'mrow', 'mi', 'mn', 'mo', 'ms', 'mtext', 'mspace', 'msup', 'msub', 'msubsup', 'mfrac', 'msqrt', 'mroot',
  'mover', 'munder', 'munderover', 'mmultiscripts', 'mprescripts', 'none', 'mtable', 'mtr', 'mtd', 'mstyle',
  'mpadded', 'mphantom', 'menclose', 'merror', 'semantics', 'mlabeledtr',
]);
const MATH_ATTRIBUTES = new Set([
  'display', 'displaystyle', 'scriptlevel', 'mathvariant', 'mathcolor', 'mathbackground', 'form', 'fence', 'separator',
  'stretchy', 'symmetric', 'largeop', 'movablelimits', 'accent', 'accentunder', 'lspace', 'rspace', 'minsize', 'maxsize',
  'linethickness', 'width', 'height', 'depth', 'voffset', 'notation', 'columnalign', 'rowalign', 'columnspacing',
  'rowspacing', 'columnlines', 'rowlines', 'frame', 'framespacing', 'rowspan', 'columnspan', 'upstrike', 'class', 'style',
]);
const MATH_CLASS = /^(?:tml-[a-z0-9-]+|chr-[a-z-]+|wbk-[a-z-]+|ff-[a-z-]+|mathcal|mathscr|menclose|upstrike|downstrike|sout|longdiv-(?:top|arc)|phasor-(?:bottom|angle)|circle-pad|textcircle|actuarial|special-fraction)$/;
const MATH_STYLES = new Set([
  'color', 'background-color', 'padding', 'padding-left', 'padding-right', 'padding-top', 'padding-bottom', 'border',
  'border-top', 'border-bottom', 'border-left', 'border-right', 'border-width', 'border-style', 'border-color', 'width',
  'height', 'margin-left', 'margin-right', 'math-depth', 'display', 'text-align', 'vertical-align',
]);
const MATH_VALUE = /^[-#a-zA-Z0-9.% ]{0,64}$/;
const MATH_LIMITS = { nodes: 3000, depth: 40 };

function readMath(raw: unknown): MarketMathNode | undefined {
  const count = { n: 0 };
  const node = (v: unknown, depth: number): MarketMathNode | string | undefined => {
    if (typeof v === 'string') return v.length <= 200 ? v : undefined;
    if (!isItem(v) || typeof v.t !== 'string' || !MATH_ELEMENTS.has(v.t) || ++count.n > MATH_LIMITS.nodes || depth > MATH_LIMITS.depth) return undefined;
    const a: Record<string, string> = {};
    if (isItem(v.a)) {
      for (const [k, value] of Object.entries(v.a)) {
        if (!MATH_ATTRIBUTES.has(k) || typeof value !== 'string') continue;
        if (k === 'class') { const cls = value.split(/\s+/).filter((c) => MATH_CLASS.test(c)); if (cls.length) a.class = cls.join(' '); continue; }
        if (k === 'style') {
          const style = value.split(';').map((d) => d.split(':').map((x) => x.trim()))
            .filter(([prop, val, ...rest]) => !rest.length && prop && MATH_STYLES.has(prop.toLowerCase()) && val && MATH_VALUE.test(val))
            .map(([prop, val]) => `${prop!.toLowerCase()}:${val}`).join(';');
          if (style) a.style = style;
          continue;
        }
        if (MATH_VALUE.test(value)) a[k] = value;
      }
    }
    const c: Array<MarketMathNode | string> = [];
    if (v.c !== undefined) {
      if (!Array.isArray(v.c)) return undefined;
      for (const child of v.c) { const kept = node(child, depth + 1); if (kept === undefined) return undefined; c.push(kept); }
    }
    return { t: v.t, ...(Object.keys(a).length ? { a } : {}), ...(c.length ? { c } : {}) };
  };
  const root = node(raw, 0);
  return typeof root === 'object' && root.t === 'math' ? root : undefined;
}

/** 一串块;认不出或缺字段的那一块跳过。 */
function readBlocks(raw: unknown, depth: number): MarketArticleBlock[] {
  if (!Array.isArray(raw) || depth > MAX_BLOCK_DEPTH) return [];
  return raw.map((b) => readBlock(b, depth)).filter((b): b is MarketArticleBlock => !!b);
}

/** 列表的一项;读不出时 null(整个列表不显示,序号会对不上)。 */
function readItem(raw: unknown, depth: number): MarketListItem | null {
  if (!isItem(raw)) return null;
  const runs = readRuns(raw.runs);
  if (!runs) return null;
  const blocks = readBlocks(raw.blocks, depth + 1);
  return { runs, ...(typeof raw.checked === 'boolean' ? { checked: raw.checked } : {}), ...(blocks.length ? { blocks } : {}) };
}

/** 文章的一块;认不出或缺字段时 null(这一块不显示)。 */
function readBlock(raw: unknown, depth: number): MarketArticleBlock | null {
  if (!isItem(raw)) return null;
  const b = raw;
  switch (b.kind) {
    case 'lede': case 'p': {
      const runs = readRuns(b.runs);
      return runs ? { kind: b.kind, runs } : null;
    }
    case 'h': {
      const runs = readRuns(b.runs);
      const level = b.level === 3 || b.level === 4 ? b.level : 2;
      return runs ? { kind: 'h', level, runs } : null;
    }
    case 'quote': {
      const blocks = readBlocks(b.blocks, depth + 1);
      return blocks.length ? { kind: 'quote', blocks } : null;
    }
    case 'list': case 'steps': {
      if (!Array.isArray(b.items)) return null;
      const list = b.items.map((item) => readItem(item, depth));
      if (list.some((item) => !item)) return null;
      const items = list as MarketListItem[];
      if (b.kind === 'list') return { kind: 'list', items };
      const start = Number.isSafeInteger(b.start) && (b.start as number) >= 0 ? b.start as number : undefined;
      return { kind: 'steps', ...(start !== undefined && start !== 1 ? { start } : {}), items };
    }
    case 'table': {
      const row = (r: unknown) => (Array.isArray(r) ? r.map(readRuns) : null);
      const head = b.head === undefined ? undefined : row(b.head);
      const rows = Array.isArray(b.rows) ? b.rows.map(row) : null;
      if (!rows || head === null || head?.some((c) => !c) || rows.some((r) => !r || r.some((c) => !c))) return null;
      const align = Array.isArray(b.align) ? b.align.map((a) => (ALIGNS as readonly unknown[]).includes(a) ? a as (typeof ALIGNS)[number] : null) : undefined;
      return { kind: 'table', ...(head ? { head: head as MarketTextRun[][] } : {}), ...(align ? { align } : {}), rows: rows as MarketTextRun[][][] };
    }
    case 'image': {
      if (typeof b.src !== 'string') return null;
      const tint = color(b.color);
      return { kind: 'image', src: mediaUrl(b.src), ...(typeof b.caption === 'string' ? { caption: b.caption } : {}), ...(tint ? { color: tint } : {}) };
    }
    case 'rule': return { kind: 'rule' };
    case 'math': {
      const math = readMath(b.math);
      return math && typeof b.tex === 'string' ? { kind: 'math', tex: b.tex, math } : null;
    }
    case 'notes': {
      // 脚注只在最外层;一条读不出就整块不给,免得序号对不上
      if (depth > 0 || !Array.isArray(b.items) || !b.items.length) return null;
      const items = b.items.map((item) => (isItem(item) ? readRuns(item.runs) : undefined));
      return items.every((runs) => runs?.length) ? { kind: 'notes', items: items.map((runs) => ({ runs: runs! })) } : null;
    }
    default: return null;
  }
}

const SHELF_STYLES: readonly MarketShelfStyle[] = ['lockups', 'tiles', 'ranked'];
const CHART_KINDS = ['hot', 'rising', 'new', 'rated'] as const;
const isChart = (v: unknown): v is (typeof CHART_KINDS)[number] => (CHART_KINDS as readonly unknown[]).includes(v);

/** 「正在发生」只放开发者走 PR 投的稿子:介绍与活动。不自动生成条目。 */
const HAPPENING_KINDS = ['story', 'event'] as const;

/** `shelves` 里的一个货架;认不出类型或缺字段时 null,调用方再试它的 `fallback`(另一个货架的 id)。 */
function readShelf(id: string, raw: unknown, language: Language): MarketShelf | null {
  const s = raw as Record<string, unknown>;
  if (!s || typeof s !== 'object') return null;
  const text = (v: unknown) => { const t = v as IndexText | undefined; return t?.zh && t.en ? pick(language, t) : undefined; };
  const title = text(s.title), subtitle = text(s.subtitle);
  const tint = color(s.tint), ink = color(s.color);
  const look = { ...(title ? { title } : {}), ...(subtitle ? { subtitle } : {}), ...(tint ? { tint } : {}), ...(ink ? { color: ink } : {}) };
  const style = (fallback: MarketShelfStyle) => (SHELF_STYLES.includes(s.style as MarketShelfStyle) ? s.style as MarketShelfStyle : fallback);
  switch (s.type) {
    case 'happening': {
      const kinds = strings(s.kinds).filter((k): k is (typeof HAPPENING_KINDS)[number] => (HAPPENING_KINDS as readonly string[]).includes(k));
      return { id, type: 'happening', ...(kinds.length ? { kinds } : {}), ...look };
    }
    case 'collection': {
      const packages = strings(s.packages);
      return title && packages.length ? { id, type: 'collection', style: style('lockups'), ...look, title, packages } : null;
    }
    case 'chart':
      return isChart(s.chart) ? { id, type: 'chart', chart: s.chart, style: style('ranked'), ...look } : null;
    case 'packages': {
      const q = (s.query ?? {}) as Record<string, unknown>;
      if (!title) return null;
      const tags = strings(q.tags);
      return {
        id, type: 'packages', style: style('lockups'), ...look, title,
        query: {
          ...(typeof q.category === 'string' && q.category ? { category: q.category } : {}), ...(tags.length ? { tags } : {}), ...(q.certified === true ? { certified: true } : {}), ...(q.official === true ? { official: true } : {}),
          ...(isChart(q.sort) ? { sort: q.sort } : {}), ...(Number.isInteger(q.limit) ? { limit: Math.min(30, Math.max(3, q.limit as number)) } : {}),
        },
      };
    }
    default: return null;
  }
}

const describeError = (err: unknown, language: Language) => err instanceof LocalizedError ? err.describe(language) : err instanceof Error ? err.message : String(err);
/** 包名当文件名,作用域包的 `/` 换成 `__`。 */
const fileName = (name: string) => name.replace('/', '__');
const toComment = (node: GraphqlComment): ExtensionComment => ({
  id: node.id,
  // 删了号的用户在 GitHub 上显示为 ghost
  author: node.author?.login ?? 'ghost',
  ...(node.author?.avatarUrl ? { avatar: node.author.avatarUrl } : {}),
  body: node.body,
  createdAt: node.createdAt,
});


/**
 * 包里的自描述文件按请求语言取成 `ExtensionDescribe`。文件是作者写的、索引仓原样转存,
 * 缺字段或类型不对的工具、事件、提示词丢掉,整份不是对象时是 undefined。
 */
function localizeDescribe(raw: unknown, language: Language): ExtensionDescribe | undefined {
  if (!isItem(raw)) return undefined;
  const say = (value: unknown): string | undefined => typeof value === 'string' ? value
    : isItem(value) && typeof value.zh === 'string' && typeof value.en === 'string' ? (value as { zh: string; en: string })[authorLanguage(language)] : undefined;
  const out: ExtensionDescribe = {};
  const tools = items(raw.tools).flatMap((t) => {
    const summary = say(t.summary);
    return typeof t.name === 'string' && typeof t.description === 'string'
      ? [{ name: t.name, description: t.description, tags: strings<ToolTag>(t.tags), ...(summary ? { summary } : {}) }] : [];
  });
  if (tools.length) out.tools = tools;
  const events = items(raw.events).flatMap((e) => {
    const description = say(e.description);
    return typeof e.type === 'string' && description !== undefined ? [{ type: e.type, description }] : [];
  });
  if (events.length) out.events = events;
  if (isItem(raw.provider)) {
    const p = raw.provider;
    out.provider = { protocols: strings(p.protocols), auth: strings<ProviderAuth>(p.auth), local: p.local === true, input: strings<ProviderDescribe['input'][number]>(p.input) };
  }
  if (isItem(raw.bot)) {
    const memory = raw.bot.memory, form = isItem(memory) ? say(memory.form) : undefined;
    out.bot = { worlds: strings(raw.bot.worlds), ...(isItem(memory) && typeof memory.name === 'string' ? { memory: { name: memory.name, form: form ?? '' } } : {}) };
  }
  const prompts = items(raw.prompts).flatMap((p) => {
    const role = p.role === 'envPrompt' || p.role === 'prefix' ? p.role as 'envPrompt' | 'prefix' : undefined;
    return typeof p.key === 'string' && typeof p.title === 'string' && typeof p.content === 'string'
      ? [{ key: p.key, title: p.title, content: p.content, ...(role ? { role } : {}) }] : [];
  });
  if (prompts.length) out.prompts = prompts;
  return out;
}

export interface IndexFileOptions {
  /** 换掉 raw.githubusercontent.com 的索引源,目录结构与它相同;缺省用 raw */
  base?: string;
  /** GitHub 令牌;contents API 带上它每小时 5000 次,不带时每个 IP 60 次 */
  token?: string;
  fetch?: typeof fetch;
}

/** 同一个文件的一处来源。 */
interface Source { url: string; headers: Record<string, string>; timeoutMs: number }

function contentsSource(path: string, ref: string, token?: string): Source {
  return {
    url: `${CONTENTS_API}/${path}?ref=${ref}`,
    headers: { Accept: 'application/vnd.github.raw', 'User-Agent': 'Cortico', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    timeoutMs: API_TIMEOUT_MS,
  };
}

/**
 * 依次问各处,给第一处读成的内容与它的序号。连不上、超时、回 404 以外的非 2xx 或正文读不出时问下一处;404 是文件不存在,
 * 内容为 null,不再往下问。都失败时抛错,依次写出每一处的主机与原因。
 */
async function readFirst<T>(fetchImpl: typeof fetch, sources: readonly Source[], read: (res: Response) => Promise<T>): Promise<{ value: T | null; from: Source }> {
  const failures: string[] = [];
  for (const from of sources) {
    const { url, headers, timeoutMs } = from;
    let res: Response;
    try { res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) }); } catch (err) { failures.push(fetchFailure(url, err)); continue; }
    if (res.status === 404) return { value: null, from };
    if (!res.ok) {
      // 额度用完时 GitHub 回 403 或 429,剩余次数在这个头里
      const limited = res.headers.get('x-ratelimit-remaining') === '0' ? ' (x-ratelimit-remaining: 0)' : '';
      failures.push(`${new URL(url).host}: ${res.status} ${res.statusText}${limited}`);
      continue;
    }
    try { return { value: await read(res), from }; } catch (err) { failures.push(fetchFailure(url, err)); }
  }
  throw new Error(failures.join('; '));
}

/**
 * 读索引仓 main 上的一个 JSON 文件。先问 `base`(raw 的 CDN 不限次数);连不上、超时、回非 2xx 或正文不是 JSON 时
 * 改问 GitHub contents API。404 是文件不存在,回 null,不再往下问。两处都失败时抛错,依次写出每一处的主机与原因。
 */
export async function fetchIndexFile(path: string, opts: IndexFileOptions = {}): Promise<unknown> {
  const sources = [
    { url: `${opts.base ?? RAW_BASE}/${path}`, headers: {}, timeoutMs: RAW_TIMEOUT_MS },
    contentsSource(path, 'main', opts.token),
  ];
  return (await readFirst(opts.fetch ?? fetch, sources, (res) => res.json() as Promise<unknown>)).value;
}

export interface ExtensionMarketOptions {
  /** 扩展目录:令牌文件与索引缓存放在这里 */
  dir: string;
  /** 随应用带的一代;文件不在时当作没带。 */
  snapshotFile?: string;
  log: Logger;
  fetch?: typeof fetch;
}

/** 官方索引、GitHub 登录、投票与评论;WebUI 的扩展页经它读写索引仓。 */
export class ExtensionMarket {
  private readonly dir: string;
  private readonly snapshotFile: string | undefined;
  private readonly log: Logger;
  private readonly fetch: typeof fetch;
  /** 最近一次读指针时站点没读成、由 contents API 给的:这一代的其余文件先问它,不再逐个等站点超时。 */
  private siteDown = false;
  /** 当前用的一代(来自网络、缓存文件或随应用带的)与读到的时间;`stale` 是最近一次读失败的原因，失败后续用的这段时间里每个请求都带上它 */
  private current: { generation: Generation; atMs: number; stale?: unknown } | null = null;
  /** 正在读的那一次,同时来的请求共用 */
  private reading: Promise<{ generation: Generation; stale?: unknown }> | null = null;
  /** 帖子标题(包名) → 节点 id 与网址 */
  private discussions: Map<string, { id: string; url: string }> | null = null;
  /** 每次登录或退出加一;后台等待授权的循环发现它变了就停下 */
  private loginRun = 0;

  constructor(opts: ExtensionMarketOptions) {
    this.dir = opts.dir;
    this.snapshotFile = opts.snapshotFile;
    this.log = opts.log;
    this.fetch = opts.fetch ?? fetch;
  }

  /**
   * 市场列表:当前一代 `list.json` 里这一类的包,显示名与简介按 `authorLanguage` 取 `text.<zh|en>.json`,
   * 补上认证、官方说明、取代与讨论帖地址;`installed` 是已装的包名。
   * 这次读不到、或 `REFRESH_WAIT_MS` 内没读完时用手上的一代(内存、缓存文件或随应用带的),`index.stale` 是原因;
   * 一代都没有时改用 `npmSearch` 列 npm 上的包(没有标签与徽标),`index.error` 是原因,`npm` 为 true。
   */
  async list(kind: ExtensionKind, npmSearch: () => Promise<ExtensionSearchHit[]>, installed: ReadonlySet<string>, language: Language): Promise<{ hits: ExtensionSearchHit[]; index: MarketIndex; npm?: boolean }> {
    let read: { generation: Generation; stale?: unknown };
    const lang = authorLanguage(language);
    try { read = await this.load(lang); } catch (err) {
      return { hits: await npmSearch(), index: { tags: {}, error: describeError(err, language) }, npm: true };
    }
    const { list, rules, stats } = read.generation;
    const texts = (await this.textOf(read.generation, lang)).packages;
    const hits = list.packages
      .filter((p) => p.kind === kind && !this.blockedEntry(rules, p.name, p.maintainers))
      .map((p): ExtensionSearchHit => {
        const override = rules.overrides?.[p.name];
        const t = texts[p.name];
        const s = stats.packages[p.name];
        return {
          name: p.name,
          version: p.version,
          description: t?.description ?? '',
          kind: p.kind,
          ...(p.published ? { date: p.published } : {}),
          ...(p.created ? { created: p.created } : {}),
          ...(p.maintainers ? { maintainers: p.maintainers } : {}),
          ...(p.license ? { license: p.license } : {}),
          ...(p.keywords ? { keywords: p.keywords } : {}),
          downloads: s?.downloads ?? NO_DOWNLOADS,
          dependents: 0,
          links: { npm: `https://www.npmjs.com/package/${p.name}` },
          installed: installed.has(p.name),
          ...(t?.displayName ? { displayName: t.displayName } : {}),
          ...(p.authors?.length ? { author: p.authors[0]!.name, authors: p.authors } : {}),
          ...(p.os ? { os: p.os } : {}),
          ...(p.icon ? { icon: mediaUrl(p.icon) } : {}),
          ...(p.screenshots?.length ? { screenshots: p.screenshots.map(mediaUrl) } : {}),
          ...(p.screenshots?.length && Array.isArray(p.screenshotColors) && p.screenshotColors.length === p.screenshots.length
            ? { screenshotColors: p.screenshotColors.map((c) => color(c) ?? '') } : {}),
          ...(p.summary ? { summary: p.summary } : {}),
          ...(p.tags?.length ? { tags: p.tags } : {}),
          ...(override?.note ? { note: pick(language, override.note) } : {}),
          ...(rules.certified?.includes(p.name) ? { certified: true } : {}),
          ...(p.official ? { official: true } : {}),
          ...(p.isNew ? { isNew: true } : {}),
          ...(override?.supersededBy ? { supersededBy: override.supersededBy } : {}),
          ...(s?.rating ? { rating: { up: s.rating.up, down: s.rating.down, comments: s.rating.comments, discussion: discussionUrl(s.rating.discussion) } } : {}),
        };
      });
    const stale = read.stale === undefined ? undefined : describeError(read.stale, language);
    return {
      hits,
      index: {
        tags: this.vocabulary(rules, language),
        categories: this.categories(rules, language),
        ...(rules.newDays !== undefined ? { newDays: rules.newDays } : {}),
        window: stats.window,
        ...(stale ? { stale } : {}),
      },
    };
  }

  /**
   * 把详情文件里的多语言文字、自描述与更新日志合进包详情,与包文档同时读取;显示名与简介按 `list` 的规则取。
   * 详情文件对应索引扫到的那个版本,包详情是别的版本时只合更新日志。读不到时详情原样返回。
   */
  async mergePackage(name: string, detail: Promise<ExtensionPackageDetail>, language: Language): Promise<ExtensionPackageDetail> {
    const file = PACKAGE_NAME.test(name) ? this.detailFile(name).catch((err: unknown) => {
      this.log.warn('扩展市场的详情文件读取失败', { name, error: err instanceof Error ? err.message : String(err) });
      return null;
    }) : Promise.resolve(null);
    const [info, found] = await Promise.all([detail, file]);
    if (!found) return info;
    const same = found.version === info.version;
    const locale = same ? found.locales?.[authorLanguage(language)] : undefined;
    const displayName = locale?.displayName ?? (same ? found.displayName : undefined);
    const describe = same ? localizeDescribe(found.describe, language) : undefined;
    return {
      ...info,
      ...(displayName ? { displayName } : {}),
      ...(locale?.description ? { description: locale.description } : {}),
      ...(describe ? { describe } : {}),
      ...(found.changelog && Object.keys(found.changelog).length ? { changelog: found.changelog } : {}),
      ...(found.changelogUrl ? { changelogUrl: found.changelogUrl } : {}),
    };
  }

  /**
   * 安装前要提醒的:包的警示标签与说明、官方说明、拉黑原因,按请求语言。在列表里的包用 Action 合好的标签;
   * 不在列表里的(刚发布、还没扫到)按粘住名单与官方覆盖算。一代都没读到过时是 null,调用方照常放行。
   */
  async risk(name: string, language: Language): Promise<ExtensionRisk | null> {
    let generation: Generation;
    try { ({ generation } = await this.load()); } catch { return null; }
    const { rules, list } = generation;
    const override = rules.overrides?.[name];
    const listedTags = list.packages.find((p) => p.name === name)?.tags;
    const tags = listedTags ?? [...new Set([...rules.sticky?.[name] ?? [], ...override?.addTags ?? []])].filter((id) => !override?.removeTags?.includes(id));
    const warnings = tags.filter((id) => rules.tags[id]?.style === 'warning')
      .map((id) => ({ id, label: pick(language, rules.tags[id]!.label), hint: pick(language, rules.tags[id]!.hint) }));
    const blocked = rules.blocked?.packages?.[name];
    return {
      warnings,
      ...(override?.note ? { note: pick(language, override.note) } : {}),
      ...(blocked ? { blocked: pick(language, blocked) } : {}),
    };
  }

  /**
   * 发现页的编辑内容,文字按请求语言取好,媒体换成 `GET /api/extensions/market-file` 的地址。
   * 布局里排进头图的稿子进 `heroes`,其余进 `stories`。不在上线时间里的稿子不给:用的可能是断网时缓存里的旧一代。
   * `pages` 是各页的货架:布局只列货架 id,这里换成 `shelves` 里的货架(读不出时换成它的 fallback)。一代都没读到过时抛错。
   */
  async feed(language: Language, now = new Date()): Promise<MarketFeed> {
    const { feed } = (await this.load()).generation;
    const at = now.getTime();
    const live = (p: MarketFeedPost) => !(p.starts && Date.parse(p.starts) > at) && !(p.ends && Date.parse(p.ends) <= at);
    const posts = new Map<string, MarketFeedPost>();
    for (const raw of feed.posts ?? []) {
      try {
        const post = readPost(raw as FeedPost, language);
        if (post && live(post)) posts.set(post.id, post);
      } catch (err) {
        this.log.warn('扩展市场的一篇稿子读不出,跳过', { error: err instanceof Error ? err.message : String(err) });
      }
    }
    const shelves = feed.shelves && typeof feed.shelves === 'object' ? feed.shelves : {};
    const raw = (id: unknown) => (typeof id === 'string' && Object.hasOwn(shelves, id) ? shelves[id] : undefined);
    const shelf = (id: unknown) => (typeof id === 'string' && raw(id) !== undefined ? readShelf(id, raw(id), language) : null);
    const heroIds = (feed.layout?.heroes ?? []).filter((id): id is string => typeof id === 'string' && posts.has(id));
    const heroSet = new Set(heroIds);
    const pages: Record<string, MarketShelf[]> = {};
    for (const [page, ids] of Object.entries(feed.layout?.pages ?? {})) {
      if (!Array.isArray(ids)) continue;
      pages[page] = ids.map((id) => shelf(id) ?? shelf((raw(id) as { fallback?: unknown } | undefined)?.fallback))
        .filter((s): s is MarketShelf => !!s);
    }
    return {
      heroes: heroIds.map((id) => {
        const p = posts.get(id)!;
        return {
          id, ...(p.author ? { author: p.author } : { package: p.package }), kind: p.kind, ...(p.eyebrow ? { eyebrow: p.eyebrow } : {}),
          title: p.title, subtitle: p.body, ...(p.starts ? { starts: p.starts } : {}), ...(p.ends ? { ends: p.ends } : {}),
          poster: p.cover, ...(p.coverColors ? { posterColors: p.coverColors } : {}), ...(p.video ? { video: p.video } : {}), article: p.article,
        };
      }),
      stories: [...posts.values()].filter((p) => !heroSet.has(p.id)).map(({ video: _video, ...story }) => story),
      ...(feed.layout?.pages ? { pages } : {}),
    };
  }

  /**
   * 市场的一个媒体文件(`a/<哈希>.<扩展名>`):先看缓存目录,没有再问当前的源并存下。文件按内容命名,存下就不再变。
   * 存不下(磁盘满、数据目录只读)时给下载到的内容 `body`。路径不合格式时抛 400,源上没有时是 null。
   */
  async file(path: string): Promise<MarketFile | null> {
    const match = MEDIA_PATH.exec(path);
    if (!match) throw marketError((t) => t.badMarketFile(path), 400);
    const file = join(this.dir, CACHE_DIR, 'files', path);
    const type = MEDIA_TYPES[match[1]!]!;
    if (this.touch(file)) return { file, type };
    const body = await this.fetchSite(path, 'bytes');
    if (!body) return null;
    // 文件名是内容 sha256 的前 16 位:对不上的(镜像回了错误页、被截断)不存,免得一直坏着
    if (sha256(body).slice(0, 16) !== path.slice(2, 18)) throw marketError((t) => t.marketFileMismatch(path), 502);
    let saved = false;
    this.keep(() => { writeAtomic(file, body); saved = true; }, path);
    return saved ? { file, type } : { body, type };
  }

  /** 已装包被官方拉黑时的原因;按最近一次读到的一代,本进程还没读过时按缓存文件或随应用带的。 */
  blocked(name: string, language: Language): string | undefined {
    const rules = (this.current ??= this.cached())?.generation.rules;
    const reason = rules && this.blockedEntry(rules, name);
    return reason ? pick(language, reason) : undefined;
  }

  /** 读市场数据用的源:`configured` 是扩展页配的,没配时 null;`base` 是实际读的那一处(GitHub Pages 站点或它的镜像)。 */
  indexBase(): MarketIndexBase {
    const configured = this.readJsonFile<{ indexBase?: string }>(SETTINGS_FILE)?.indexBase ?? null;
    return { configured, base: configured ?? PAGES_BASE };
  }

  /**
   * 把源改成 `url`(去掉末尾的 `/`),空串恢复 GitHub Pages;不是 http(s) 地址时抛 400。
   * 下次读时先问新的源;缓存留着,新的源也读不到时照样用。
   */
  setIndexBase(url: string): MarketIndexBase {
    const value = url.trim().replace(/\/+$/, '');
    if (value && !(/^https?:\/\/\S+$/i.test(value) && URL.canParse(value))) throw marketError((t) => t.badIndexBase(value), 400);
    const file = join(this.dir, SETTINGS_FILE);
    if (value) this.writeJsonFile(SETTINGS_FILE, { indexBase: value });
    else if (existsSync(file)) unlinkSync(file);
    if (this.current) this.current.atMs = 0;
    return this.indexBase();
  }

  account(): GithubAccount {
    const token = this.token();
    return token ? { login: token.login, ...(token.avatar ? { avatar: token.avatar } : {}) } : {};
  }

  /**
   * 向 GitHub 要设备码并在后台等用户授权,授权后取账号写进令牌文件;WebUI 按 `interval` 查 `account()`。
   * 再次登录或退出时之前的等待作废。用户拒绝或码过期时记一条日志,WebUI 在过期时提示重新登录。
   */
  async login(): Promise<GithubDeviceCode> {
    const run = ++this.loginRun;
    const code = await this.form<{ device_code?: string; user_code: string; verification_uri: string; expires_in: number; interval: number; error_description?: string; error?: string }>(
      'https://github.com/login/device/code', { client_id: GITHUB_APP_CLIENT_ID });
    if (!code.device_code) throw marketError((t) => t.githubFailed(code.error_description ?? code.error ?? ''), 502);
    const deviceCode = code.device_code;
    void this.awaitAuthorization(run, deviceCode, code.interval, Date.now() + code.expires_in * 1000)
      .catch((err: unknown) => this.log.warn('GitHub 登录没有完成', { error: err instanceof Error ? err.message : String(err) }));
    return { userCode: code.user_code, verificationUri: code.verification_uri, expiresIn: code.expires_in, interval: code.interval };
  }

  /** 删掉本机令牌,停下进行中的登录。GitHub 那边的授权不撤销,用户在 GitHub 设置里自己撤。 */
  logout(): void {
    this.loginRun++;
    const file = join(this.dir, GITHUB_TOKEN_FILE);
    if (existsSync(file)) unlinkSync(file);
  }

  /** 改成 `vote` 或撤回(`null`):先撤掉本账号的另一种 reaction,再加上要的那种。回应是投完后的实时数。 */
  async vote(name: string, vote: 'up' | 'down' | null): Promise<ExtensionRating> {
    const { id } = await this.discussion(name);
    const before = await this.rating(id);
    for (const value of ['up', 'down'] as const) {
      if (before.mine === value && vote !== value) {
        await this.graphql('mutation($id: ID!, $content: ReactionContent!) { removeReaction(input: { subjectId: $id, content: $content }) { clientMutationId } }', { id, content: REACTIONS[value] });
      }
    }
    if (vote && before.mine !== vote) {
      await this.graphql('mutation($id: ID!, $content: ReactionContent!) { addReaction(input: { subjectId: $id, content: $content }) { clientMutationId } }', { id, content: REACTIONS[vote] });
    }
    return this.rating(id);
  }

  /**
   * 一页评论,新的在前;`cursor` 是上一页回的 `next`。登录了用令牌实时读(被管理员隐藏的不列出),
   * 没登录读快照;包还没有讨论帖时是空页。
   */
  async comments(name: string, cursor: string | undefined): Promise<ExtensionCommentPage> {
    this.checkName(name);
    if (!this.token()) return this.snapshotPage(name, cursor);
    const found = await this.findDiscussion(name);
    if (!found) return { comments: [], total: 0, pageSize: COMMENTS_PAGE_SIZE };
    const data = await this.graphql<{ node: { url: string; comments: {
      totalCount: number;
      pageInfo: { hasPreviousPage: boolean; startCursor: string | null };
      nodes: Array<GraphqlComment & { replies: { nodes: GraphqlComment[] } }>;
    } } }>(`query($id: ID!, $before: String) { node(id: $id) { ... on Discussion { url
      comments(last: ${COMMENTS_PAGE_SIZE}, before: $before) { totalCount pageInfo { hasPreviousPage startCursor }
        nodes { ${COMMENT_FIELDS} replies(first: ${GRAPHQL_PAGE_MAX}) { nodes { ${COMMENT_FIELDS} } } } } } } }`,
    { id: found.id, before: cursor ?? null });
    const page = data.node.comments;
    const comments = page.nodes.filter((node) => !node.isMinimized).reverse().map((node) => {
      const replies = node.replies.nodes.filter((reply) => !reply.isMinimized).map(toComment);
      return { ...toComment(node), ...(replies.length ? { replies } : {}) };
    });
    return {
      comments,
      total: page.totalCount,
      pageSize: COMMENTS_PAGE_SIZE,
      ...(page.pageInfo.hasPreviousPage && page.pageInfo.startCursor ? { next: page.pageInfo.startCursor } : {}),
      discussion: data.node.url,
    };
  }

  /** 发一条评论;`replyTo` 是顶层评论的 id,给了就是回复那条。回应是新发的这条。 */
  async comment(name: string, body: string, replyTo: string | undefined): Promise<ExtensionComment> {
    const { id } = await this.discussion(name);
    const data = await this.graphql<{ addDiscussionComment: { comment: GraphqlComment } }>(
      `mutation($id: ID!, $body: String!, $replyTo: ID) { addDiscussionComment(input: { discussionId: $id, body: $body, replyToId: $replyTo }) { comment { ${COMMENT_FIELDS} } } }`,
      { id, body, replyTo: replyTo ?? null });
    return toComment(data.addDiscussionComment.comment);
  }

  private async awaitAuthorization(run: number, deviceCode: string, interval: number, deadlineMs: number): Promise<void> {
    while (run === this.loginRun && Date.now() < deadlineMs) {
      await new Promise((resolve) => setTimeout(resolve, interval * 1000).unref());
      if (run !== this.loginRun) return;
      const reply = await this.form<{ access_token?: string; error?: string; error_description?: string; interval?: number }>(
        'https://github.com/login/oauth/access_token',
        { client_id: GITHUB_APP_CLIENT_ID, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
      if (reply.access_token) {
        const user = await this.api<{ login: string; avatar_url?: string }>('https://api.github.com/user', reply.access_token);
        if (run !== this.loginRun) return;
        const token: TokenFile = { token: reply.access_token, login: user.login, ...(user.avatar_url ? { avatar: user.avatar_url } : {}) };
        mkdirSync(this.dir, { recursive: true });
        writeFileSync(join(this.dir, GITHUB_TOKEN_FILE), JSON.stringify(token, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
        return;
      }
      if (reply.error === 'authorization_pending') continue;
      // GitHub 要求收到 slow_down 后把间隔加长,回应里带新的间隔
      if (reply.error === 'slow_down') { interval = reply.interval ?? interval + 5; continue; }
      throw new Error(reply.error_description ?? reply.error ?? 'no access_token');
    }
  }

  private token(): TokenFile | null {
    const file = join(this.dir, GITHUB_TOKEN_FILE);
    return existsSync(file) ? JSON.parse(readTextFile(file)) as TokenFile : null;
  }

  private checkName(name: string): void {
    if (!PACKAGE_NAME.test(name)) throw marketError((t) => t.badPackageName(name), 400);
  }

  private blockedEntry(rules: RulesFile, name: string, maintainers: readonly string[] = []): IndexText | undefined {
    return rules.blocked?.packages?.[name] ?? maintainers.map((m) => rules.blocked?.publishers?.[m]).find(Boolean);
  }

  private vocabulary(rules: RulesFile, language: Language): Record<string, MarketTag> {
    return Object.fromEntries(Object.entries(rules.tags).map(([id, tag]) => [id, {
      label: pick(language, tag.label), hint: pick(language, tag.hint), ...(tag.style ? { style: tag.style } : {}),
    }]));
  }

  /** 类别按语言取好名字与说明;`all`、`other` 是客户端自己的，格式不对的跳过。 */
  private categories(rules: RulesFile, language: Language): MarketCategory[] {
    return Object.entries(rules.categories ?? {}).flatMap(([id, c]) => {
      const tags = strings(c?.tags);
      if (id === 'all' || id === 'other' || !tags.length || !c.label || !c.hint) return [];
      return [{ id, label: pick(language, c.label), hint: pick(language, c.hint), tags }];
    });
  }

  private readJsonFile<T>(name: string): T | null {
    const file = join(this.dir, name);
    return existsSync(file) ? JSON.parse(readTextFile(file)) as T : null;
  }

  /** 一代写进缓存文件;写不进(磁盘满、数据目录只读)只记日志,这次读到的照常用。 */
  private saveGeneration(generation: Generation): void {
    this.keep(() => this.writeJsonFile(GENERATION_CACHE_FILE, generation), GENERATION_CACHE_FILE);
  }

  /** 写缓存;失败只记一条日志:缓存只是省下次的下载,不该让这次的结果作废。 */
  private keep(write: () => void, what: string): void {
    try { write(); } catch (err) {
      this.log.warn('扩展市场的缓存写不进去', { file: what, error: err instanceof Error ? err.message : String(err) });
    }
  }

  private writeJsonFile(name: string, value: unknown): void {
    writeAtomic(join(this.dir, name), JSON.stringify(value) + '\n');
  }

  /** 缓存文件里的与随应用带的两代里生成得晚的那个;没有或格式不认识的不算,都没有时 null。 */
  private cached(): { generation: Generation; atMs: number; stale?: unknown } | null {
    const found = [join(this.dir, GENERATION_CACHE_FILE), this.snapshotFile].flatMap((file) => {
      if (!file || !existsSync(file)) return [];
      try {
        const generation = JSON.parse(readTextFile(file)) as Generation;
        return generation.pointer.schema === SCHEMA ? [generation] : [];
      } catch { return []; }
    });
    const [first, second] = found;
    if (!first) return null;
    return { generation: second && second.pointer.generated > first.pointer.generated ? second : first, atMs: 0 };
  }

  /** 当前一代的首屏数据,两种语言的显示名都在;读不全时抛。 */
  snapshot(): Promise<Generation> { return this.fetchGeneration(undefined, ['zh', 'en']); }

  /**
   * 当前一代。内存里的不到 `POINTER_CACHE_MS` 直接用,过了就重读(`refresh`)。手上有一代时最多等 `REFRESH_WAIT_MS`,
   * 到时先给手上的,`stale` 写明还没读完;`patient` 为 true 时等到读完。手上一代都没有、又读不到时抛。
   */
  private async load(language?: 'zh' | 'en', patient = false): Promise<{ generation: Generation; stale?: unknown }> {
    const kept = this.current ??= this.cached();
    if (kept && Date.now() - kept.atMs < POINTER_CACHE_MS) return { generation: kept.generation, ...(kept.stale === undefined ? {} : { stale: kept.stale }) };
    const reading = this.refresh(kept, language);
    if (!kept || patient) return reading;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ generation: Generation; stale: unknown }>((resolve) => {
      timer = setTimeout(() => resolve({ generation: kept.generation, stale: marketError((t) => t.marketSlow(REFRESH_WAIT_MS / 1000), 504) }), REFRESH_WAIT_MS);
    });
    try { return await Promise.race([reading, late]); } finally { clearTimeout(timer); }
  }

  /**
   * 重读 `pointer.json`:代没变只续时间,变了读齐首屏文件、写进缓存文件。读不到时续用 `kept`,`stale` 是这次的错误;
   * 没有 `kept` 才抛。
   */
  private refresh(kept: { generation: Generation } | null, language: 'zh' | 'en' | undefined): Promise<{ generation: Generation; stale?: unknown }> {
    return this.reading ??= (async () => {
      try {
        const generation = await this.fetchGeneration(kept?.generation, language ? [language] : []);
        if (generation !== kept?.generation) this.saveGeneration(generation);
        this.current = { generation, atMs: Date.now() };
        this.prune();
        return { generation };
      } catch (err) {
        if (!kept) throw err;
        this.log.warn('扩展市场数据读取失败,用上次读到的', { error: err instanceof Error ? err.message : String(err) });
        // 失败也续一段时间,免得每个请求都等一次超时;这段时间里的请求都带着这次的原因
        this.current = { generation: kept.generation, atMs: Date.now(), stale: err };
        return { generation: kept.generation, stale: err };
      } finally {
        this.reading = null;
      }
    })();
  }

  /**
   * 读 `pointer.json`(带时间参数,不吃 CDN 的缓存)。代和统计都和 `known` 一样就回 `known`;只有统计变了只读统计文件;
   * 代变了并行读这一代的首屏文件与统计,显示名与简介只读 `languages` 里的(没列的由 `textOf` 用到再补)。
   * Pages 刚换代、旧代的文件没了时重读一次指针。
   */
  private async fetchGeneration(known: Generation | undefined, languages: ReadonlyArray<'zh' | 'en'>, retry = true): Promise<Generation> {
    const pointer = this.checkSchema(await this.fetchSite(`pointer.json?t=${Date.now()}`, 'json') as PointerFile | null, 'pointer.json');
    if (!/^[0-9a-f]{12}$/.test(pointer.generation) || !/^[0-9a-f]{12}$/.test(pointer.stats)) throw marketError((t) => t.indexMissing('pointer.json'), 502);
    const sameGeneration = pointer.generation === known?.pointer.generation;
    if (sameGeneration && pointer.stats === known.pointer.stats) return known;
    const part = async <T extends { schema: number }>(name: string) => {
      const path = `g/${pointer.generation}/${name}.json`;
      return this.checkSchema(await this.fetchSite(path, 'json') as T | null, path);
    };
    try {
      if (sameGeneration) return { ...known, pointer, stats: await this.fetchStats(pointer) };
      const [list, rules, feed, stats, ...texts] = await Promise.all([
        part<ListFile>('list'), part<RulesFile>('rules'), part<FeedFile>('feed'), this.fetchStats(pointer),
        ...languages.map((language) => part<TextFile>(`text.${language}`)),
      ]);
      return { pointer, list, rules, feed, stats, text: Object.fromEntries(languages.map((language, i) => [language, texts[i]])) };
    } catch (err) {
      if (retry && err instanceof LocalizedError && err.status === 404) return this.fetchGeneration(known, languages, false);
      throw err;
    }
  }

  /** 指针指的统计文件,核对内容哈希。 */
  private async fetchStats(pointer: PointerFile): Promise<StatsFile> {
    const path = `s/stats.${pointer.stats}.json`;
    return this.checkSchema(this.verifiedJson<StatsFile>(path, await this.fetchSite(path, 'bytes')), path);
  }

  /**
   * 这一代 `language` 的显示名与简介;一代里还没有时读来补上并写进缓存文件。读不到时用另一种语言的,都没有就是空的。
   */
  private async textOf(generation: Generation, language: 'zh' | 'en'): Promise<TextFile> {
    const have = generation.text[language];
    if (have) return have;
    const path = `g/${generation.pointer.generation}/text.${language}.json`;
    try {
      const text = this.checkSchema(await this.fetchSite(path, 'json') as TextFile | null, path);
      generation.text[language] = text;
      if (this.current?.generation === generation) this.saveGeneration(generation);
      return text;
    } catch (err) {
      this.log.warn('扩展市场的显示名读取失败,先用另一种语言的', { path, error: err instanceof Error ? err.message : String(err) });
      return generation.text[language === 'zh' ? 'en' : 'zh'] ?? { schema: SCHEMA, packages: {} };
    }
  }

  /** 按内容哈希命名的 JSON(`…/<名字>.<哈希12>.json`):核对哈希再解析;没有时 null,对不上时抛 502。 */
  private verifiedJson<T>(path: string, body: Buffer | null): T | null {
    if (!body) return null;
    if (sha256(body).slice(0, 12) !== /\.([0-9a-f]{12})\.json$/.exec(path)?.[1]) throw marketError((t) => t.marketFileMismatch(path), 502);
    return JSON.parse(body.toString('utf8')) as T;
  }

  /** 缓存文件还在时刷新它的修改时间(一天最多一次),给 `prune` 看;不在时 false。 */
  private touch(file: string): boolean {
    let mtimeMs: number;
    try { ({ mtimeMs } = statSync(file)); } catch { return false; }
    const now = Date.now();
    if (now - mtimeMs > DAY_MS) { try { utimesSync(file, now / 1000, now / 1000); } catch { /* 只读也照样能用 */ } }
    return true;
  }

  /** 删掉 `files/` 里 30 天没用过的缓存文件;在后台跑,一个进程一天最多一次。 */
  private prunedAtMs = 0;
  private prune(): void {
    const now = Date.now();
    if (now - this.prunedAtMs < DAY_MS) return;
    this.prunedAtMs = now;
    const root = join(this.dir, CACHE_DIR, 'files');
    void (async () => {
      let removed = 0;
      for (const entry of await readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])) {
        if (!entry.isFile()) continue;
        const file = join(entry.parentPath, entry.name);
        try {
          if (now - (await stat(file)).mtimeMs > CACHE_UNUSED_MS) { await unlink(file); removed++; }
        } catch { /* 正被读或已经没了,下次再说 */ }
      }
      if (removed) this.log.info('扩展市场清掉了 30 天没用过的缓存文件', { removed });
    })();
  }

  private checkSchema<T extends { schema: number }>(value: T | null, file: string): T {
    if (!value) throw marketError((t) => t.indexMissing(file), 404);
    if (value.schema !== SCHEMA) throw marketError((t) => t.indexSchema(file, String(value.schema), SCHEMA), 502);
    return value;
  }

  /**
   * `v2/<path>` 的内容;404 是 null。媒体只问源站;JSON 在源站读不成时经 contents API 读索引仓的 `DATA_BRANCH` 分支,
   * API 不带令牌时每个 IP 每小时 60 次,撑不住媒体。都读不成时抛错,写出每一处的主机与原因。
   */
  private async fetchSite(path: string, as: 'json'): Promise<unknown>;
  private async fetchSite(path: string, as: 'bytes'): Promise<Buffer | null>;
  private async fetchSite(path: string, as: 'json' | 'bytes'): Promise<unknown> {
    const site: Source = { url: `${this.indexBase().base}/v2/${path}`, headers: {}, timeoutMs: SITE_TIMEOUT_MS };
    const file = path.replace(/\?.*$/, '');
    const pointer = file === 'pointer.json';
    const api = contentsSource(`v2/${file}`, DATA_BRANCH, this.token()?.token);
    const sources = MEDIA_PATH.test(file) ? [site] : this.siteDown && !pointer ? [api, site] : [site, api];
    const { value, from } = await readFirst<unknown>(this.fetch, sources, async (res) => (as === 'json' ? await res.json() : Buffer.from(await res.arrayBuffer())));
    if (pointer) this.siteDown = from === api;
    return value;
  }

  /**
   * 包名在当前一代里时按哈希读的不可变文件(详情 `d/` 的哈希在列表里,评论快照 `c/` 的在统计里),先看缓存目录;
   * 不在列表里或没有这个文件时 null。站上已经没有这个文件(刚换代,旧的删了)时重读一次指针再找。
   */
  private async hashed<T extends { schema: number }>(name: string, dir: 'd' | 'c', retry = true): Promise<T | null> {
    const { list, stats } = (await this.load(undefined, !retry)).generation;
    const hash = dir === 'd' ? list.packages.find((p) => p.name === name)?.detail : stats.packages[name]?.comments;
    if (!hash || !/^[0-9a-f]{12}$/.test(hash)) return null;
    const path = `${dir}/${fileName(name)}.${hash}.json`;
    const cache = join(this.dir, CACHE_DIR, 'files', path);
    if (this.touch(cache)) {
      // 写坏了(比如写到一半进程被关)的当作没有,重新下载
      try { return JSON.parse(readTextFile(cache)) as T; } catch { /* 往下重新下载 */ }
    }
    const body = await this.fetchSite(path, 'bytes');
    if (!body && retry && this.current) {
      this.current.atMs = 0;
      return this.hashed<T>(name, dir, false);
    }
    const value = this.checkSchema(this.verifiedJson<T>(path, body), path);
    this.keep(() => writeAtomic(cache, body!), path);
    return value;
  }

  private detailFile(name: string): Promise<DetailFile | null> { return this.hashed<DetailFile>(name, 'd'); }

  private async snapshotPage(name: string, cursor: string | undefined): Promise<ExtensionCommentPage> {
    if (cursor !== undefined && !/^\d+$/.test(cursor)) throw marketError((t) => t.badCursor(cursor), 400);
    const snapshot = await this.hashed<CommentsSnapshot>(name, 'c');
    if (!snapshot) return { comments: [], total: 0, pageSize: COMMENTS_PAGE_SIZE };
    const from = Number(cursor ?? 0);
    const end = from + COMMENTS_PAGE_SIZE;
    return {
      comments: snapshot.comments.slice(from, end),
      total: snapshot.comments.length,
      pageSize: COMMENTS_PAGE_SIZE,
      ...(end < snapshot.comments.length ? { next: String(end) } : {}),
      discussion: snapshot.discussion,
    };
  }

  /** 包的讨论帖;没登录抛 428,帖子还没开抛 409。 */
  private async discussion(name: string): Promise<{ id: string; url: string }> {
    this.checkName(name);
    if (!this.token()) throw marketError((t) => t.githubLoginRequired, 428);
    const found = await this.findDiscussion(name);
    if (!found) throw marketError((t) => t.noDiscussion(name), 409);
    return found;
  }

  /** 列出讨论区分类里的帖子按标题找。找到的帖子在进程内一直沿用;没找到时重新列一次,Action 可能刚开了帖。 */
  private async findDiscussion(name: string): Promise<{ id: string; url: string } | undefined> {
    const listed = this.discussions?.get(name);
    if (listed) return listed;
    const byTitle = new Map<string, { id: string; url: string }>();
    for (let after: string | null = null; ;) {
      const data: { repository: { discussions: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{ id: string; title: string; url: string; category: { slug: string } }>;
      } } } = await this.graphql(`query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) {
        discussions(first: ${GRAPHQL_PAGE_MAX}, after: $after) { pageInfo { hasNextPage endCursor } nodes { id title url category { slug } } } } }`,
      { owner: REPO_OWNER, name: REPO_NAME, after });
      const page = data.repository.discussions;
      for (const node of page.nodes) if (node.category.slug === DISCUSSION_CATEGORY) byTitle.set(node.title, { id: node.id, url: node.url });
      if (!page.pageInfo.hasNextPage) break;
      after = page.pageInfo.endCursor;
    }
    this.discussions = byTitle;
    return byTitle.get(name);
  }

  /** 讨论帖首楼的喜欢、不喜欢与本账号的票;评论数含回复。 */
  private async rating(id: string): Promise<ExtensionRating> {
    const data = await this.graphql<{ node: GraphqlRating }>(`query($id: ID!) { node(id: $id) { ... on Discussion { ${RATING_FIELDS} } } }`, { id });
    const group = (value: 'up' | 'down') => data.node.reactionGroups.find((g) => g.content === REACTIONS[value]);
    const mine = (['up', 'down'] as const).find((value) => group(value)?.viewerHasReacted);
    const comments = data.node.comments;
    return {
      up: group('up')?.reactors.totalCount ?? 0,
      down: group('down')?.reactors.totalCount ?? 0,
      comments: comments.totalCount + comments.nodes.reduce((sum, node) => sum + node.replies.totalCount, 0),
      discussion: data.node.url,
      ...(mine ? { mine } : {}),
    };
  }

  /** 用本机令牌调 GraphQL。没登录抛 428;令牌被撤销或失效时删掉令牌文件,同样抛 428。 */
  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const token = this.token();
    if (!token) throw marketError((t) => t.githubLoginRequired, 428);
    const url = 'https://api.github.com/graphql';
    let res: Response;
    try {
      res = await this.fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token.token}`, 'Content-Type': 'application/json', 'User-Agent': 'Cortico' }, body: JSON.stringify({ query, variables }) });
    } catch (err) { throw new Error(fetchFailure(url, err)); }
    if (res.status === 401) { this.logout(); throw marketError((t) => t.githubLoginRequired, 428); }
    const reply = await res.json() as { data?: T; errors?: Array<{ message: string }>; message?: string };
    if (!res.ok || reply.errors?.length || !reply.data) {
      const detail = reply.errors?.map((e) => e.message).join('; ') ?? reply.message ?? `${res.status} ${res.statusText}`;
      throw marketError((t) => t.githubFailed(detail), 502);
    }
    return reply.data;
  }

  private async api<T>(url: string, token: string): Promise<T> {
    let res: Response;
    try { res = await this.fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Cortico' } }); } catch (err) { throw new Error(fetchFailure(url, err)); }
    if (!res.ok) throw new Error(`${new URL(url).host}: ${res.status} ${res.statusText}`);
    return await res.json() as T;
  }

  /** github.com 的 OAuth 端点:表单进、要 JSON 回;出错时也是 200,原因在 `error` 里。 */
  private async form<T>(url: string, body: Record<string, string>): Promise<T> {
    let res: Response;
    try {
      res = await this.fetch(url, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Cortico' }, body: new URLSearchParams(body).toString() });
    } catch (err) { throw new Error(fetchFailure(url, err)); }
    if (!res.ok) throw marketError((t) => t.githubFailed(`${res.status} ${res.statusText}`), 502);
    return await res.json() as T;
  }
}

function sha256(data: Buffer): string { return createHash('sha256').update(data).digest('hex'); }

/** 先写旁边的临时文件再改名:进程在写到一半时被关,留下的也只是临时文件,原文件要么是旧的要么是完整的新的。 */
function writeAtomic(file: string, data: string | Buffer): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temp, data);
  try { renameSync(temp, file); } catch (err) {
    try { unlinkSync(temp); } catch { /* 已经没了 */ }
    // Windows 上目标正被别的请求读着时改名会失败;按内容命名的文件那时已经是同样的内容
    if (!existsSync(file)) throw err;
  }
}
