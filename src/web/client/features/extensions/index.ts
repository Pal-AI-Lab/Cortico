/** 扩展管理页。扩展信息与运行状态由服务端提供；安装后要不要重启进程以安装回应的 `restartRequired` 为准，卸载即生效。World 与供应商页面共用内容。 */

import { GAP, joined, listed as inList, named as labelled } from '../../core/punctuation.ts';
import { S as COMMON } from '../../ui/strings.ts';
import { errText } from '../../ui/errors.ts';
import { pageStep } from '../../ui/page-step.ts';
import { stepReport } from '../../ui/sheet.ts';
import { get, post, pickPath } from '../../core/api.ts';
import { deviceName, remoteWorlds, type LinkStateView, type RemoteWorldView } from '../../core/link.ts';
import { extensionForWorld } from '../worlds/library.ts';
import { icon, brandMark, type WebUiIconName } from '../../ui/icons.ts';
import { dialogEnvironment, notice } from '../../ui/index.ts';
import { confirm as confirmDialog } from '../../ui/overlay.ts';
import { renderMarkdown } from './markdown.ts';
import { gallery, takeImages } from './gallery.ts';
import type { FeatureContext } from '../feature.ts';
import { S } from './strings.ts';
import { catalogCategoryIds, categoryTone, inCatalogCategory, isFunctionTag, type CatalogCategory, type CatalogCategoryEntry } from './catalog.ts';
import { isSvgUrl, risingValue, statsOf, wilsonLower, type Stats } from './rank.ts';
import { readable } from '../../ui/readable.ts';
import { explain, plainHint } from '../../ui/hover-hint.ts';
import { problemPopover, problemAnchorVisible, listProblem, scrollerOf, wheelInto } from '../../ui/problem.ts';
import { cssMs, fold, foldTo, measureReflow, motionLevel, motionTiming, resize } from '../../core/motion.ts';
import { rise } from '../../ui/page-sheet.ts';
import { edgeArrows } from '../../ui/strip.ts';
import { keepScroll, type ScrollKeeper } from '../../core/places.ts';
import { matchRanges, matchRank, prepareFields, searchTerms, type MatchRank, type PreparedFields } from './search.ts';
import { atWidth } from '../../ui/fit-row.ts';

/** The fade at the ends of a row of chips, in pixels (styles.css `.extension-strip`). */
const STRIP_FADE = 32;

/** Replies a comment shows before the rest wait behind a button. */
const REPLY_PREVIEW = 2;
/** 扩展类别。与 `ExtensionKind` 同形;这一页只用它分组与选关键字。 */
export type ExtensionKindView = 'world' | 'provider' | 'bot';

/** 与 `src/web/server.ts` 的 `ExtensionInfo` 同形。 */
export interface ExtensionView {
  metadata?: Partial<PackageDetailView>;
  builtin?: boolean;
  location?: string;
  name: string;
  spec: string;
  version: string | null;
  installedVersion?: string | null;
  author?: string;
  description?: string;
  kind?: ExtensionKindView;
  api?: number;
  webUiClient: boolean;
  webUi?: 'none' | 'served' | 'missing';
  loaded: boolean;
  reason?: string;
  worldId?: string;
  label?: string;
  enabled?: boolean;
  hidden?: boolean;
  icon?: boolean;
  /** 官方索引拉黑了这个包或它的发布者时的拉黑原因。 */
  blocked?: string;
  state: 'loaded' | 'failed' | 'pending-restart' | 'removed' | 'idle';
}

/** 官方索引里的一个标签:名称与悬停说明已按界面语言取好;没有 `style` 的是普通标签。 */
export interface MarketTagView {
  label: string;
  hint: string;
  style?: 'official' | 'warning' | 'notice';
}

/** 包在官方讨论区那一帖的喜欢、不喜欢与评论数。 */
export interface RatingView {
  up: number;
  down: number;
  comments: number;
  /** 讨论帖的网页地址 */
  discussion?: string;
  /** 本机登录的 GitHub 账号投的票;没登录或没投时缺席 */
  mine?: 'up' | 'down';
}

/** 讨论帖里的一条评论;`body` 是 Markdown。 */
export interface CommentView {
  id: string;
  author: string;
  avatar?: string;
  body: string;
  createdAt: string;
  /** 对这条评论的回复,只有一层 */
  replies?: CommentView[];
}

/** 一页评论,新的在前;`next` 是下一页的游标,没有就是到底了。 */
export interface CommentPageView {
  comments: CommentView[];
  /** 顶层评论数 */
  total: number;
  /** 一页最多几条顶层评论,一共 `ceil(total / pageSize)` 页;比它旧的 Core 不给 */
  pageSize?: number;
  next?: string;
  /** 讨论帖的网页地址;还没人评论、帖子没建时缺席 */
  discussion?: string;
}

/** 本机登录的 GitHub 账号;没登录时 `login` 缺席。 */
export interface GithubAccountView {
  login?: string;
  avatar?: string;
}

/** 设备码登录:用户在 `verificationUri` 输入 `userCode`。 */
export interface DeviceCodeView {
  userCode: string;
  verificationUri: string;
  /** 秒 */
  expiresIn: number;
  interval: number;
}

/** 安装检查回的风险:警示标签(名称与说明已按界面语言取好)、官方说明与拉黑原因。 */
export interface RiskView {
  warnings: Array<{ id: string; label: string; hint: string }>;
  note?: string;
  blocked?: string;
}

/** 与 `ExtensionSummary` 同形。 */
export interface SummaryView {
  tools?: number;
  events?: number;
  protocols?: string[];
  auth?: Array<'api-key' | 'oauth' | 'device-code' | 'web-session'>;
  input?: Array<'text' | 'image' | 'audio' | 'video'>;
  local?: boolean;
  worlds?: number;
  memory?: string;
}

/** 扩展自描述里的一个工具:名字、给模型的描述、分类标签(read / write / speak / act / flow / snapshot)。 */
export interface ToolDescribeView {
  name: string;
  description: string;
  /** 给人看的一句话;缺省时市场取 description 的第一句 */
  summary?: string;
  tags: readonly string[];
}

/** 扩展自描述里的一种事件:类型与给人看的一句话说明。 */
export interface EventDescribeView {
  type: string;
  description: string;
}

/** 与 `ExtensionDescribe` 同形:扩展的自描述,按类别取用。 */
export interface ExtensionDescribeView {
  /** World 的全部工具;Bot 是 Persona 提供的工具 */
  tools?: ToolDescribeView[];
  /** World 会推出的事件 */
  events?: EventDescribeView[];
  provider?: {
    protocols: string[];
    auth: Array<'api-key' | 'oauth' | 'device-code' | 'web-session'>;
    /** 在本机跑模型 */
    local: boolean;
    input: Array<'text' | 'image' | 'audio' | 'video'>;
  };
  bot?: {
    /** 默认启用的 World id */
    worlds: string[];
    memory?: { name: string; form: string };
  };
  /** 包里带的默认提示词模板:World 的环境提示词,Bot 的 Persona 模板 */
  prompts?: PromptDescribeView[];
}

/** 一份默认提示词;`content` 是模板原文。 */
export interface PromptDescribeView {
  key: string;
  title: string;
  role?: 'envPrompt' | 'prefix';
  content: string;
}

/** 搜索回应里的市场数据部分;从没读到过时只有 `error`(列表是 npm 的搜索结果)。 */
export interface MarketIndexView {
  tags: Record<string, MarketTagView>;
  /** 市场的类别，按显示顺序;读不到索引时缺席，只剩「全部」与「其他」 */
  categories?: CatalogCategoryEntry[];
  /** 「新品」算首次发布后多少天 */
  newDays?: number;
  error?: string;
  /** 这次没读到、用的是上次读到的那一代时，没读到的原因 */
  stale?: string;
  /** 下载量 `recent` / `previous` 的统计窗口,UTC 日期,含两端 */
  window?: { from: string; to: string; previousFrom: string; previousTo: string };
}

interface UpdateView {
  name: string;
  installedVersion: string;
  latestVersion: string;
  problems: string[];
}

interface UpdateResultView {
  updates: UpdateView[];
  errors: Array<{ name: string; error: string }>;
}

/** `/api/extensions/registry` 的回应:.npmrc 的 registry 行,与 pnpm 实际用的源或读不出它的原因。 */
interface RegistryView {
  configured: string | null;
  registry?: string;
  registryError?: string;
}

/** 与 `ExtensionSearchHit` 同形。 */
export interface SearchHitView {
  name: string;
  version: string;
  description: string;
  date?: string;
  publisher?: string;
  license?: string;
  keywords?: string[];
  downloads: { total?: number; month?: number; week?: number; recent?: number; previous?: number };
  /** 首次发布时间 */
  created?: string;
  dependents: number;
  links: { npm?: string; repository?: string; homepage?: string };
  installed: boolean;
  kind?: ExtensionKindView;
  /** 页面自己补的名字:包文档或本地安装给的显示名,只用于搜索 */
  aliases?: string[];
  /** 以下来自官方索引,索引读不到时缺席。 */
  displayName?: string;
  /** 合并后的标签 id:作者声明的、keywords 里命中词表的、官方加的,减去官方删的 */
  tags?: string[];
  /** 官方对这个包的说明,通常解释提示与警示标签 */
  note?: string;
  /** 官方认证 */
  certified?: boolean;
  /** 首次发布在索引给的天数之内 */
  isNew?: boolean;
  /** 官方标明这个包已被另一个包取代,值是新包的包名 */
  supersededBy?: string;
  /** package.json 的 `os`,npm 语义:列出的是支持的平台,带 `!` 的是排除的 */
  os?: string[];
  /** 官方发布:npm 维护者里有索引列出的官方账号 */
  official?: boolean;
  /** package.json 的 author 与 npm 维护者,高级搜索按作者用 */
  author?: string;
  maintainers?: string[];
  rating?: RatingView;
  /** 索引仓库里的图标与截图地址 */
  icon?: string;
  screenshots?: string[];
  /** 截图下载完之前垫的底色(`#rrggbb`),与 `screenshots` 一一对应，空串是没有 */
  screenshotColors?: string[];
  summary?: SummaryView;
}

/** 与 `ExtensionPackageDetail` 同形。 */
export interface PackageDetailView {
  displayName?: string;
  name: string;
  version: string;
  description?: string;
  license?: string;
  keywords?: string[];
  published?: string;
  created?: string;
  versionCount: number;
  history: Array<{ version: string; date: string; problems?: string[] }>;
  deprecated?: string;
  manifest?: { kind: ExtensionKindView; api: number; webUiClient?: string; webUiStyle?: string };
  problems?: string[];
  warnings: string[];
  frameworkApi: number;
  engines?: string;
  os?: string[];
  unpackedSize?: number;
  fileCount?: number;
  dependencies: string[];
  maintainers: string[];
  author?: string;
  publisher?: string;
  links: { npm?: string; repository?: string; homepage?: string; bugs?: string };
  installed: boolean;
  installedSpec?: string;
  /** 来自官方索引,读不到时缺席 */
  describe?: ExtensionDescribeView;
  /** 版本号 → 这一版的说明(Markdown) */
  changelog?: Record<string, string>;
  /** 完整更新日志的地址 */
  changelogUrl?: string;
}

/**
 * 结果的排序口径。
 * `certified` 先排认证,其余按名字;`rating` 按赞占比的置信下界(和榜单的好评榜一样);
 * `hot`、`rising` 按下载统计(`trend`),和榜单的热门、上升最快一样，统计没到时 `hot` 按近 30 天下载量。
 */
export type HitSort = 'certified' | 'downloads' | 'hot' | 'rising' | 'date' | 'name' | 'rating';
const HIT_SORTS: readonly HitSort[] = ['certified', 'name', 'date', 'downloads', 'hot', 'rising', 'rating'];
/** 「全部」页顶上类别条每个类别的小图标 */
const CATEGORY_ICONS: Partial<Record<CatalogCategory, WebUiIconName>> = {
  all: 'list', chat: 'message', game: 'gamepad', streaming: 'play', companion: 'heart', media: 'mic',
  creative: 'palette', web: 'globe', computer: 'monitor', diagnostics: 'activity', other: 'boxes',
};
/** 索引里新加、这个版本还没配图标的类别用通用的 */
const categoryIcon = (id: CatalogCategory): WebUiIconName => CATEGORY_ICONS[id] ?? 'package';
/** 只有 World 扩展市场有下载统计，别的类别不给按热门、上升最快排 */
const TREND_SORTS: readonly HitSort[] = ['hot', 'rising'];


export interface ArrangeOptions {
  filter: string;
  /** 标签 id 换成显示名,搜索词也比标签名 */
  tagLabel?: (id: string) => string | undefined;
  hideInstalled: boolean;
  sort: HitSort;
  /** `hot`、`rising` 排序用的下载统计 */
  trend?: Stats;
  page: number;
  pageSize: number;
  /** 选中的标签,包要全部带上才算命中 */
  tags?: readonly string[];
  /** 带上其中任一标签的包不显示(用于「隐藏带警示标签的」) */
  excludeTags?: readonly string[];
  /** 只留官方发布的包 */
  officialOnly?: boolean;
  /** 只留官方认证的包 */
  certifiedOnly?: boolean;
  /** 只留新品 */
  newOnly?: boolean;
  /** 只留能在这个平台(`win32`、`darwin`、`linux`)上用的包，按包的 `os` 字段 */
  platform?: string;
  /** 高级搜索:作者(author、发布者、维护者任一包含即可)、关键字、许可证、发布时间不早于、近 30 天下载量下限 */
  author?: string;
  keyword?: string;
  license?: string;
  publishedSince?: string;
  minDownloads?: number;
}

/** 把文本写进 `el`,命中的部分包进 `<mark>`。 */
function writeMarked(el: HTMLElement, text: string, terms: readonly string[]): void {
  const doc = el.ownerDocument, nodes: Node[] = [];
  let at = 0;
  for (const [start, end] of matchRanges(text, terms)) {
    if (start > at) nodes.push(doc.createTextNode(text.slice(at, start)));
    const mark = doc.createElement('mark'); mark.className = 'extension-hit'; mark.textContent = text.slice(start, end); nodes.push(mark);
    at = end;
  }
  if (at < text.length || !nodes.length) nodes.push(doc.createTextNode(text.slice(at)));
  el.replaceChildren(...nodes);
}

/** 规整过的搜索字段按包缓存,内容没变就不重算;每敲一个字都要过一遍整份结果。 */
const preparedHits = new Map<string, { key: string; fields: PreparedFields }>();
function searchFields(h: SearchHitView, tagLabel?: (id: string) => string | undefined): PreparedFields {
  const labels = [...(h.tags ?? []).map(id => tagLabel?.(id) ?? id), ...h.keywords ?? [], h.author, h.publisher, ...h.maintainers ?? []];
  const parts = { names: [h.name, h.displayName, ...h.aliases ?? []], labels, text: [h.description, h.note] };
  const key = JSON.stringify(parts), cached = preparedHits.get(h.name);
  if (cached?.key === key) return cached.fields;
  const fields = prepareFields(parts); preparedHits.set(h.name, { key, fields });
  return fields;
}

/**
 * 在整份结果上筛选、排序、切页。registry 的搜索端点在 `keywords:` 过滤下不按文本
 * 缩小结果,所以文本匹配在这里做,规则见 search.ts。有搜索词时先按命中档次,同档再按 `sort`。
 * `page` 超出范围时收回最后一页,返回值里的 `page` 是实际用的那一页。
 */
export function arrangeHits(
  hits: readonly SearchHitView[],
  opts: ArrangeOptions,
): { matched: number; pages: number; page: number; shown: SearchHitView[] } {
  const terms = searchTerms(opts.filter);
  const ranks = new Map<SearchHitView, MatchRank>();
  const matched = hits.filter((h) => {
    if (opts.hideInstalled && h.installed) return false;
    if (opts.officialOnly && !h.official) return false;
    if (opts.certifiedOnly && !h.certified) return false;
    if (opts.newOnly && !h.isNew) return false;
    if (opts.platform && !osAllowed(h.os, opts.platform)) return false;
    const author = opts.author?.trim().toLowerCase();
    if (author && ![h.author, h.publisher, ...h.maintainers ?? []].some(v => v?.toLowerCase().includes(author))) return false;
    const keyword = opts.keyword?.trim().toLowerCase();
    if (keyword && !(h.keywords ?? []).some(k => k.toLowerCase().includes(keyword))) return false;
    if (opts.license && (h.license ?? '').toLowerCase() !== opts.license.trim().toLowerCase()) return false;
    if (opts.publishedSince && (h.date ?? '') < opts.publishedSince) return false;
    if (opts.minDownloads && (h.downloads.month ?? 0) < opts.minDownloads) return false;
    if (opts.tags?.some((t) => !h.tags?.includes(t))) return false;
    if (opts.excludeTags?.some((t) => h.tags?.includes(t))) return false;
    if (!terms.length) return true;
    const rank = matchRank(terms, searchFields(h, opts.tagLabel));
    if (rank === undefined) return false;
    ranks.set(h, rank); return true;
  });
  const score = (h: SearchHitView) => h.rating ? wilsonLower(h.rating.up, h.rating.down) : -1;
  const trend = opts.trend, recent = (h: SearchHitView) => trend ? trend.recent.get(h.name) ?? 0 : h.downloads.month ?? -1;
  const rising = (h: SearchHitView) => trend ? risingValue(trend, h.name, trend.end) : 0;
  matched.sort((a, b) => {
    const ahead = (ranks.get(b) ?? 0) - (ranks.get(a) ?? 0);
    if (ahead) return ahead;
    switch (opts.sort) {
      case 'certified': return Number(!!b.certified) - Number(!!a.certified) || a.name.localeCompare(b.name);
      case 'rating': return score(b) - score(a) || (b.rating?.up ?? 0) - (a.rating?.up ?? 0) || a.name.localeCompare(b.name);
      case 'downloads': return (b.downloads.month ?? -1) - (a.downloads.month ?? -1) || a.name.localeCompare(b.name);
      case 'hot': return recent(b) - recent(a) || a.name.localeCompare(b.name);
      case 'rising': return rising(b) - rising(a) || recent(b) - recent(a) || a.name.localeCompare(b.name);
      // 发布时间是 ISO 串,按串比就是按时间比;没有日期的排在最后
      case 'date': return (b.date ?? '').localeCompare(a.date ?? '') || a.name.localeCompare(b.name);
      default: return a.name.localeCompare(b.name);
    }
  });
  const pages = Math.max(1, Math.ceil(matched.length / opts.pageSize));
  const page = Math.min(Math.max(opts.page, 0), pages - 1);
  return { matched: matched.length, pages, page, shown: matched.slice(page * opts.pageSize, (page + 1) * opts.pageSize) };
}

/** 按 npm 对 `os` 的规则判断这个平台装不装得上:有 `!平台` 就不行;列了正向平台时要在其中;没写都行。 */
export function osAllowed(os: readonly string[] | undefined, platform: string): boolean {
  if (!os?.length) return true;
  if (os.includes('!' + platform)) return false;
  const listed = os.filter(value => !value.startsWith('!'));
  return !listed.length || listed.includes(platform);
}
const PLATFORM_NAMES: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
const platformName = (value: string) => PLATFORM_NAMES[value] ?? value;
const PLATFORM_ICONS: Record<string, WebUiIconName> = { win32: 'windows', darwin: 'apple', linux: 'linux' };
/** The platforms an `os` list lets a package run on, out of the three Cortico runs on; undefined when it names another. */
function osPlatforms(os: readonly string[]): string[] | undefined {
  if (os.some(value => !PLATFORM_ICONS[value.replace(/^!/, '')])) return undefined;
  const listed = os.filter(value => !value.startsWith('!'));
  return listed.length ? listed : Object.keys(PLATFORM_ICONS).filter(platform => !os.includes('!' + platform));
}
/** What follows a comma inside one name ("Studio, Inc."), rather than a second person after it. */
const NAME_SUFFIX = /^(?:inc|ltd|llc|llp|lp|co|corp|corporation|company|gmbh|ag|plc|pty|limited|s\.?a|s\.?l|b\.?v|oy|ab|k\.?k)\.?$/i;
/** One person of an author field, with the role written before the name ("原版：b") when there is one. */
export interface AuthorName { name: string; role?: string }
/**
 * An author field as people write it, split into its people: package.json's `author` is meant for one person, but
 * packages put several there ("a & b", "a、b", "a；原版：b", "a and b", "a / b"). Only marks that cannot be part of a
 * name split it; a comma does, unless what follows is a company suffix. The same person twice counts once.
 */
export function authorNames(author: string): AuthorName[] {
  const pieces = author.split(/\s*(?:&|＆|、|，|；|;|\s\/\s|\sand\s)\s*/i).flatMap(piece => {
    const parts = piece.split(/\s*,\s*/);
    // A comma before a company suffix stays inside the name.
    return parts.reduce<string[]>((out, part) => { if (out.length && NAME_SUFFIX.test(part)) out[out.length - 1] += `, ${part}`; else out.push(part); return out; }, []);
  });
  const seen = new Set<string>();
  return pieces.map(piece => piece.trim()).filter(Boolean).flatMap((piece): AuthorName[] => {
    const roled = /^([^：:]{1,12})[：:]\s*(.+)$/.exec(piece);
    const person: AuthorName = roled ? { name: roled[2]!.trim(), role: roled[1]!.trim() } : { name: piece };
    const key = person.name.toLowerCase();
    if (seen.has(key)) return [];
    seen.add(key); return [person];
  });
}
/** `os` 的读法:正向列表写「仅 X」,只有排除项写「不支持 X」。 */
export function osText(os: readonly string[]): string {
  const listed = os.filter(value => !value.startsWith('!'));
  return listed.length
    ? S.osOnly(listed.map(platformName).join(S.listSeparator))
    : S.osExcept(os.map(value => platformName(value.slice(1))).join(S.listSeparator));
}

type Target = { name: string; version?: string } | { path: string };
interface Life { deployment: string; bootId: string; ready: boolean }
interface PowerReport { result?: string; error?: string; steps?: Array<{ label: string; ok: boolean; elapsedMs: number; detail?: string }> }
/** 重启后轮询到的进程:同一部署、换了 bootId 且就绪才算回来了。 */
export function restartOutcome(before: Life, next: Life): 'waiting' | 'ready' | 'wrong-deployment' {
  return next.deployment !== before.deployment ? 'wrong-deployment' : next.bootId !== before.bootId && next.ready ? 'ready' : 'waiting';
}
/** 每个类别页签各自记住的筛选、分页与滚动位置。操作结果不跨刷新保存。 */
interface CategoryState {
  marketSize: number;
  filter: string; sort: HitSort; page: number;
  /** `tags` must all be on a package. 推荐 is one of certified and official. */
  tags: string[]; officialOnly: boolean; certifiedOnly: boolean; newOnly: boolean;
  /** The platform the list keeps packages for (`win32`, `darwin`, `linux`), or '' for all. */
  platform: string;
  advanced: boolean; author: string; keyword: string; license: string; sinceDays: number; minDownloads: number;
  hits: SearchHitView[]; fetched: boolean; generation: number; messages: Record<string, { text: string; bad: boolean }>;
  source: 'npm' | 'local'; input: string;
  catalogCategory: CatalogCategory; filtersFolded: boolean;
  /** Extension catalog: list every package, only installed ones, or only those not installed. */
  installation: 'all' | 'installed' | 'available';
}
/** 手动安装的 npm 输入:包名,可带 `@` 精确版本或 dist-tag。 */
export function parseInstallInput(raw: string): Target | null {
  const match = /^((?:@[a-z0-9_.-]+\/)?[a-z0-9][a-z0-9_.-]*)(?:@([a-zA-Z0-9][a-zA-Z0-9._-]*))?$/.exec(raw.trim());
  return match ? { name: match[1], ...(match[2] ? { version: match[2] } : {}) } : null;
}
/** 官方索引仓:标签、讨论区与扩展申请都在这里。 */
const INDEX_REPO = 'https://github.com/Pal-AI-Lab/cortico-extensions';
/** 预填包名的「标签」扩展申请:索引仓的网页表单,`package` 字段按查询参数预填。 */
export const tagIssueUrl = (name: string): string =>
  `${INDEX_REPO}/issues/new?${new URLSearchParams({ template: '1-tags.yml', title: `${S.tagIssuePrefix} ${name}`, package: name })}`;
/** 已装包图标的地址;版本号放进查询串,换版本后浏览器重新取。 */
export const iconUrl = (name: string, version: string | null | undefined): string =>
  '/api/extensions/icon?name=' + encodeURIComponent(name) + (version ? '&v=' + encodeURIComponent(version) : '');
/** World、供应商与 Bot 模板三类扩展。 */
type Category = ExtensionKindView;
const categories: Category[] = ['world', 'provider', 'bot'];
const LINK_ICONS = { npm: 'package', repository: 'code', homepage: 'home', bugs: 'message' } as const;
const stateLabels = { failed: S.stateFailed, 'pending-restart': S.statePendingRestart };

export interface ExtensionWorkspace {
  /** Reads only the installed packages when mounted; the catalog, updates and registry wait for the first `activate`. */
  deferCatalog?: boolean;
  restartRoot: HTMLElement;
  /** Says what the page waits for while the process restarts; empty otherwise. */
  restartStatus: HTMLElement;
  beforeReload(): void;
  /** The installed list failed to load; the next successful load arrives through `onChange`. */
  onLoadError(text: string): void;
  onChange(items: readonly ExtensionView[]): void;
  onAdded(name: string): void;
  /** The package was uninstalled. */
  onRemoved(name: string): void;
  /** Shows the installed package's row in the World library. */
  reveal(name: string): void;
  /** The installed packages that have an update, by name, each time that set changes. */
  onUpdates(updates: ReadonlyMap<string, { installedVersion: string; latestVersion: string }>): void;
}
/**
 * Shows a package's information as a page over the page's content.
 * `box` is the page's content until another call replaces it; the returned handle closes the page while `box` is still
 * the one shown.
 */
export type DetailPage = (box: HTMLElement, opener?: HTMLElement) => { dispose(): void };
/** Resolves the control an operation's error popover points at; the control may be re-rendered meanwhile. */
export type Anchor = () => Element | null | undefined;
export interface ExtensionController {
  refresh(): Promise<boolean>;
  /** Shows the market again: restores its scroll and renders the cards in view at once. */
  activate(): void;
  /** Opens the package's install information: installed version, location and releases. */
  details(name: string): void;
  /** Removes the package; `ask: false` skips the confirmation (a download nothing of which runs yet). */
  remove(name: string, anchor: Anchor, opts?: { ask?: boolean }): Promise<void>;
  /** Restarts the process, as the restart control does: asks first, then reloads the page once it is back. */
  restart(): Promise<void>;
  /** The Worlds other devices bring in; their packages are updated and uninstalled there, not here. */
  setRemote(worlds: readonly RemoteWorldView[]): void;
}

/** A folded comment's height, about eleven lines, and how much longer than that a comment must be to fold. */
const COMMENT_CLAMP_PX = 240, COMMENT_SLACK_PX = 64;
export function mountExtensionContent(ctx: FeatureContext, kind: Category, detailPage: DetailPage, workspace?: ExtensionWorkspace): ExtensionController {
  return createExtensionContent({ ...ctx, doc: ctx.root.ownerDocument }, kind, detailPage, ctx.root, workspace);
}
type ExtensionContext = Pick<FeatureContext, 'ui' | 'lifecycle' | 'capabilities'> & { doc: Document };
/** Opens the details of a World's own extension by the World's id, for the info button on the World's page. */
export function mountWorldExtensionDetails(ctx: ExtensionContext, detailPage: DetailPage): (id: string) => Promise<void> {
  return createExtensionContent(ctx, 'world', detailPage).worldDetails;
}
/** Without `root` there is no market: only the details, which read the same lists. */
function createExtensionContent({ doc, ui, lifecycle, capabilities }: ExtensionContext, kind: Category, detailPage: DetailPage, root?: HTMLElement, workspace?: ExtensionWorkspace) {
  const { signal } = lifecycle;
  const win = doc.defaultView!;
  const restartRoot = workspace?.restartRoot ?? ui.h('div', 'extension-catalog-restart');
  const canRestart = capabilities.restart === true;
  const supervised = capabilities.supervised === true;
  const storageKey = 'cortico.extensions.v3:' + win.location.origin;
  const states = Object.fromEntries(categories.map(kind => [kind, {
    marketSize: 0,
    filter: '', sort: 'certified', page: 0, tags: [], officialOnly: false, certifiedOnly: false, newOnly: false, platform: '', advanced: false, author: '', keyword: '', license: '', sinceDays: 0, minDownloads: 0, hits: [], fetched: false, generation: 0,
    messages: {}, source: 'npm', input: '', catalogCategory: 'all', filtersFolded: false, installation: 'all',
  } satisfies CategoryState])) as unknown as Record<Category, CategoryState>;
  if (root) try {
    const saved = JSON.parse(win.sessionStorage.getItem(storageKey) ?? '{}');
    for (const kind of categories) if (saved[kind]) Object.assign(states[kind], saved[kind], { hits: [], fetched: false, generation: 0, messages: {} });
    for (const kind of categories) if (!HIT_SORTS.includes(states[kind].sort) || (kind !== 'world' && TREND_SORTS.includes(states[kind].sort))) states[kind].sort = 'certified';
  } catch { /* Storage can be disabled by the browser. */ }
  /** 注意事项 the viewer excludes. They outlast the session and apply to both markets. */
  const exclusionsKey = 'cortico.extensions.exclusions.v1:' + win.location.origin;
  let exclusions: string[] = [];
  /** 市场首页拿到的下载统计，按热门、上升最快排序时用 */
  let trendCache: { hits: readonly SearchHitView[]; trend: Stats | undefined } | undefined;
  /** 当前类别列表的下载统计，列表换了才重算 */
  const currentTrend = () => {
    const hits = states[kind].hits;
    if (trendCache?.hits !== hits) {
      trendCache = { hits, trend: statsOf(hits, marketIndex.window) };
    }
    return trendCache.trend;
  };
  try { const saved: unknown = JSON.parse(win.localStorage.getItem(exclusionsKey) ?? '[]'); if (Array.isArray(saved)) exclusions = saved.filter((id): id is string => typeof id === 'string'); } catch { /* Storage can be disabled by the browser. */ }
  const saveExclusions = () => { try { win.localStorage.setItem(exclusionsKey, JSON.stringify(exclusions)); } catch { /* Optional browser state. */ } };
  let installed: ExtensionView[] = [];
  /** Packages on other devices, by name. */
  let remote: ReadonlyMap<string, RemoteWorldView> = new Map();
  const remoteOf = (name: string) => installed.some(item => item.name === name && item.state !== 'removed') ? undefined : remote.get(name);
  let updates = new Map<string, UpdateView>();
  const announceUpdates = () => workspace?.onUpdates(new Map(updates));
  let directory = '';
  /** 服务端的 `process.platform`;列表回来之前是空串,这时不按平台拦安装。 */
  let platform = '';
  /** The package information now shown. */
  let detail: { box: HTMLElement; handle: { dispose(): void } } | undefined;
  /** 最近一次搜索用的 registry;市场为空时提示里写出它。 */
  let registry = '';
  /** 最近一次搜索带回的官方索引;读不到时是空词表,标签、徽标与评论区都不显示。 */
  let marketIndex: MarketIndexView = { tags: {} };
  let registrySetting: RegistryView | null = null;
  /** npm 源输入框里没保存的值;切换类别页签时保留。 */
  let registryDraft: string | null = null;
  let registryInput: HTMLInputElement | null = null;
  /** npm 源下拉是否展开;读不出源时自动展开。 */
  let registryOpen = false;
  let loadGeneration = 0, updateGeneration = 0;
  /**
   * The extension catalog's hits before any sidebar choice. Excluded tags take their packages out first, so no
   * sidebar choice brings them back; `unexcluded` keeps them, to count what the exclusions hide.
   */
  const catalogHits = (state: CategoryState, unexcluded = false): SearchHitView[] => {
    const hits = [...state.hits];
    // Providers and Bot templates have no separate library, so local packages remain accessible without npm results.
    if (kind !== 'world') for (const item of installed) {
      if (item.kind !== kind || item.state === 'removed' || hits.some(hit => hit.name === item.name)) continue;
      hits.push({ name: item.name, version: item.installedVersion ?? item.version ?? '', description: item.description ?? item.metadata?.description ?? '', displayName: item.metadata?.displayName ?? item.label,
        author: item.author ?? item.metadata?.author, kind, installed: true, downloads: { month: 0 }, dependents: 0, links: item.metadata?.links ?? {} });
    }
    const excluded = unexcluded ? [] : exclusions;
    return excluded.length ? hits.filter(hit => !(hit.tags ?? []).some(id => excluded.includes(id))) : hits;
  };
  /** Repaints the extension catalog's category list: counts and the selected category. */
  let paintCategories: (() => void) | undefined;
  /** A second click on the selected category goes back to all. Picking a category starts its tags afresh: 推荐, selected tags and exclusions are cleared. */
  function selectCategory(value: CatalogCategory) {
    const state = states[kind]; state.catalogCategory = state.catalogCategory === value ? 'all' : value;
    state.tags = []; state.certifiedOnly = state.officialOnly = state.newOnly = false;
    if (exclusions.length) { exclusions = []; saveExclusions(); }
    state.page = 0; renderMarket(); save();
  }
  /** Loads and searches in flight; the catalog toolbar's refresh icon spins while any runs. */
  let refreshing = 0;
  let refreshControl: HTMLElement | undefined;
  /** The spinning icon finishes its current turn before it stops. */
  const settleSpin = () => {
    const turning = refreshControl?.querySelector('.icon')?.getAnimations?.()[0];
    if (!turning) { refreshControl?.classList.remove('is-spinning'); return; }
    refreshControl!.addEventListener('animationiteration', () => { if (!refreshing) refreshControl?.classList.remove('is-spinning'); }, { once: true, signal });
  };
  const refreshed = <T,>(work: Promise<T>) => {
    refreshing++; refreshControl?.classList.add('is-spinning');
    return work.finally(() => { if (--refreshing === 0) settleSpin(); });
  };
  /** The refresh button hides the cards while the list reloads, then deals them back in, so a refresh shows even when nothing changed. */
  let replays = 0;
  async function replayCards(work: Promise<unknown>) {
    const run = ++replays, grid = marketGrid;
    if (motionLevel(win) === 'low') { await work; return; }
    grid.classList.add('is-reloading');
    await Promise.all([work.catch(() => {}), new Promise(resolve => win.setTimeout(resolve, motionTiming(grid, 'fast').duration))]);
    if (signal.aborted || run !== replays) return;
    grid.classList.remove('is-reloading');
    grid.querySelectorAll<HTMLElement>(':scope > .extension-market-card').forEach((card, index) => card.animate?.([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { ...motionTiming(card, 'fast'), delay: Math.min(index, 10) * 20, fill: 'backwards' }));
  }
  /** The list's scroll, kept for this window session (ui/places.ts); made with the list. */
  let scrollKeeper: ScrollKeeper | undefined;
  /** 正在安装或删除的包;同一个包的第二次操作等前一次回来。 */
  const busy = new Set<string>();
  const panel = ui.h('div', 'extension-category world-catalog'), scrollRoot = ui.h('div', 'world-catalog-scroll');
  let filterTimer = 0;
  /** Narrow, the filters start folded and stand over the results. */
  const narrowFilters = root && atWidth(root.closest<HTMLElement>('.world-workspace') ?? root, signal, 720, (_, first) => {
    if (first) { syncFilterLayout?.(); return; }
    // the rail folding on its own passes through narrow widths: only the width that lasts counts
    win.clearTimeout(filterTimer);
    filterTimer = win.setTimeout(() => { if (!signal.aborted) syncFilterLayout?.(true); }, 300);
  });
  let narrowFiltersOpen = false;
  let syncFilterLayout: ((animate?: boolean) => void) | undefined;
  // 历史版本下拉:在同一个抽屉或同一页详情里点别处就收起;确认框等别的浮层里的点击不算
  doc.addEventListener('click', event => { for (const open of doc.querySelectorAll<HTMLDetailsElement>('.extension-releases[open]')) if (!open.contains(event.target as Node) && open.closest('.modalcard, .page-sheet')?.contains(event.target as Node)) open.open = false; }, { signal });
  let marketGrid: HTMLElement, marketPager: HTMLElement;
  let tagBar: HTMLElement | undefined, activeBar: HTMLElement | undefined, warningControl: HTMLElement | undefined, clearButton: HTMLButtonElement | undefined, licenseList: HTMLElement | undefined;
  let messageNodes: Record<string, HTMLElement> = {};
  let listErrorText = '';
  const save = () => {
    try {
      const { hits: _hits, fetched: _fetched, generation: _gen, messages: _messages, ...saved } = states[kind];
      win.sessionStorage.setItem(storageKey, JSON.stringify({ ...JSON.parse(win.sessionStorage.getItem(storageKey) ?? '{}'), [kind]: saved }));
    } catch { /* Optional browser state. */ }
  };
  function message(owner: Category, area: string, text: string, bad = false) {
    states[owner].messages[area] = { text, bad };
    if (owner === kind) { paintMessage(area); paintListProblems(); }
  }
  function paintMessage(area: string) {
    const node = messageNodes[area], said = states[kind].messages[area];
    if (!node || !said) return;
    // a source that is set but cannot be used is changed in the box above it, not read again
    if (said.bad) node.replaceChildren(listProblem(doc, said.text, registrySetting?.registryError ? undefined : loadRegistry));
    else node.textContent = said.text;
  }
  /** The extension catalog lists one card per row, so it pages in fixed sizes instead of filling columns. */
  const CATALOG_PAGE_SIZES = [10, 20, 30, 50], CATALOG_PAGE_SIZE = 30;
  const pageSize = () => CATALOG_PAGE_SIZES.includes(states[kind].marketSize) ? states[kind].marketSize : CATALOG_PAGE_SIZE;
  function sizePicker() {
    const state = states[kind];
    const label = ui.h('label', 'extension-size'); label.append(ui.h('span', '', COMMON.perPage));
    label.append(ui.select({ value: String(pageSize()), options: CATALOG_PAGE_SIZES.map(value => ({ value: String(value), label: String(value) })), onChange: value => {
      state.marketSize = Number(value); state.page = 0; renderMarket(); save();
    } })); return label;
  }
  function pager(node: HTMLElement, total: number, page: number, size: number, change: (page: number) => void) {
    node.classList.add('extension-pager');
    node.replaceChildren(ui.h('span', 'muted', S.shown(total ? page * size + 1 : 0, Math.min(total, (page + 1) * size), total)), ui.h('span', 'grow'));
    const pages = Math.max(1, Math.ceil(total / size)); if (pages === 1) return;
    pageButtons(node, page, pages - 1, change);
  }
  /**
   * Appends 上一页, where the list is and 下一页 to `node`. `last` is the last page's index, or undefined while it is not
   * known yet (a list read page by page): then only the page shows, and 下一页 stays on. Returns 下一页.
   */
  function pageButtons(node: HTMLElement, page: number, last: number | undefined, change: (page: number) => void): HTMLButtonElement {
    const prev = pageStep(ui.button(COMMON.prevPage, { onClick: () => change(page - 1) }), 'prev'); prev.disabled = page === 0;
    const next = pageStep(ui.button(COMMON.nextPage, { onClick: () => change(page + 1) }), 'next'); next.disabled = page === last;
    node.append(prev, ui.h('span', 'page-of', last === undefined ? String(page + 1) : S.pageOf(page + 1, last + 1)), next);
    return next;
  }
  /** 包文档按 name@version 缓存,失败的也留着:registry 连不上时翻页、筛选不会反复重发。 */
  const detailsCache = new Map<string, Promise<PackageDetailView>>();
  /** The cached details that failed: drawing cards again does not ask for them again, opening one does. */
  const failedDetails = new Set<string>();
  /** 包文档里的显示名:索引没给显示名的包,卡片标题等文档回来才有,搜索也要认它。 */
  const documentNames = new Map<string, string>();
  /** 卡片标题可能用到的其他名字(包文档的、本地安装的显示名与名称),搜索都认。 */
  const named = (hit: SearchHitView): SearchHitView => {
    const local = installed.find(item => item.name === hit.name);
    const aliases = [documentNames.get(hit.name), local?.metadata?.displayName, local?.label].filter((name): name is string => !!name && name !== hit.displayName);
    return aliases.length ? { ...hit, aliases } : hit;
  };
  function fetchDetail(name: string, version?: string, retry = false) {
    const key = name + '@' + (version ?? 'latest');
    if (retry && failedDetails.delete(key)) detailsCache.delete(key);
    let request = detailsCache.get(key);
    if (!request) {
      request = get<PackageDetailView>('/api/extensions/package?name=' + encodeURIComponent(name) + (version ? '&version=' + encodeURIComponent(version) : ''), { signal });
      detailsCache.set(key, request);
      void request.then(data => { if (data.displayName) documentNames.set(name, data.displayName); }, () => { failedDetails.add(key); });
    }
    return request;
  }
  /** Shows an empty information page, which waits for its package. */
  function openPage(): HTMLElement {
    const box = ui.h('div', 'extension-detail');
    box.append(ui.placeholder(S.loadingDetail)); loadingSince.set(box, win.performance.now());
    detail = { box, handle: detailPage(box) };
    return box;
  }
  /** `catalog`: the market data still being read; the page is drawn again with it. */
  function showLocal(item: ExtensionView, box = openPage(), catalog?: Promise<void>) {
    const local: PackageDetailView = { name: item.name, version: item.installedVersion ?? item.version ?? '—', versionCount: 0, history: [], warnings: [], frameworkApi: item.api ?? 0, dependencies: [], maintainers: [], links: {}, installed: true, ...item.metadata, description: item.description ?? item.metadata?.description, author: item.author };
    const paint = (data: PackageDetailView) => renderDetail(box, data, kind, states[kind].hits.find(hit => hit.name === item.name), item);
    paint(local);
    const read = () => !item.builtin && !/^(link:|file:)/.test(item.spec) && item.state !== 'removed'
      ? fetchDetail(item.name, undefined, true).then(data => ({ data, error: undefined }), error => ({ data: local, error: errText(error) }))
      : undefined;
    const show = async (request: ReturnType<typeof read>, catalog?: Promise<void>): Promise<void> => {
      const [{ data, error }] = await Promise.all([request ?? { data: local, error: undefined }, catalog]);
      if (!box.isConnected) return;
      if (catalog || error === undefined) paint(data);
      if (error !== undefined) detailLoadError(box, error, () => show(read()));
    };
    const request = read();
    if (request || catalog) void show(request, catalog);
  }
  /** 累计、近 30 天、近 7 天;npm 下载统计没答上来的项显示「—」。 */
  function downloadsText(hit: SearchHitView) {
    return S.downloads(ui.fmt.count(hit.downloads.total), ui.fmt.count(hit.downloads.month), ui.fmt.count(hit.downloads.week));
  }
  /**
   * 包声明了图标就显示图标;没有或取不到时显示 Cortico 标志。`data-state`:`loading` 时整块什么都不画(没有底和阴影,
   * styles.css),但仍占位、能点;`loaded` 是图标，`mark` 是 Cortico 标志。SVG 图标带 `data-svg`(市场页等第一张位图，
   * styles.css)。头像不能拖出去。
   */
  function packageAvatar(src?: string) {
    const avatar = ui.h('span', 'extension-avatar');
    const fallback = ui.h('span', 'extension-avatar-default');
    fallback.append(brandMark(doc));
    avatar.append(fallback);
    if (!src) { avatar.dataset.state = 'mark'; return avatar; }
    const image = ui.h('img', 'extension-avatar-image'); image.alt = ''; image.draggable = false; image.src = src; fallback.hidden = true;
    if (isSvgUrl(src)) avatar.dataset.svg = '';
    avatar.dataset.state = image.complete && image.naturalWidth ? 'loaded' : 'loading';
    image.addEventListener('load', () => { avatar.dataset.state = 'loaded'; }, { signal, once: true });
    image.addEventListener('error', () => { image.remove(); fallback.hidden = false; avatar.dataset.state = 'mark'; delete avatar.dataset.svg; }, { signal });
    avatar.prepend(image);
    return avatar;
  }
  const warningTags = () => Object.keys(marketIndex.tags).filter(id => marketIndex.tags[id].style === 'warning');
  /** 标签的颜色分组:红、蓝、普通、黄。 */
  const tagGroup = (id: string) => { const style = marketIndex.tags[id].style; return style === 'warning' ? -2 : style === 'official' ? -1 : style === 'notice' ? 1 : 0; };
  /** 按颜色分组,组内按词表顺序;词表里没有的 id 不显示。 */
  function orderedTags(ids: readonly string[] = []) {
    const order = Object.keys(marketIndex.tags);
    const rank = (id: string) => tagGroup(id) * order.length + order.indexOf(id);
    return ids.filter(id => marketIndex.tags[id]).sort((a, b) => rank(a) - rank(b));
  }
  const problems = problemPopover(doc, signal);
  /** Operation errors whose control was out of view, by operation; each opens once its control is in view. */
  const pendingProblems = new Map<string, { anchor: Anchor; text: string }>();
  /** Opens the first waiting error whose control is in view, unless another error is on show. */
  function showProblems() {
    if (signal.aborted || problems.open) return;
    for (const [key, note] of pendingProblems) {
      if (!problemAnchorVisible(note.anchor())) continue;
      pendingProblems.delete(key); problems.show(note.anchor, note.text); return;
    }
  }
  /** Opens an operation's error beside its control, or once the control comes into view. */
  function controlProblem(key: string, anchor: Anchor, text: string) {
    pendingProblems.delete(key);
    if (problemAnchorVisible(anchor())) problems.show(anchor, text); else pendingProblems.set(key, { anchor, text });
  }
  const marketControl = (name: string) => marketGrid?.querySelector(`.extension-market-card[data-name="${CSS.escape(name)}"] .extension-get`);
  const restartControl = () => restartRoot?.querySelector('.extension-restart');
  /** Failed reads of the installed list, the search, the market data and the updates, above the toolbar, each with its retry; the cards stay. */
  function paintListProblems() {
    const node = messageNodes.list, { market: failed, updates: unchecked, index: incomplete } = states[kind].messages;
    const lines: Array<[string, () => Promise<unknown>]> = [];
    if (listErrorText) lines.push([listErrorText, load]);
    if (failed?.bad) lines.push([failed.text, () => search(kind)]);
    else if (marketIndex.error) lines.push([S.indexFailed(marketIndex.error), () => search(kind)]);
    for (const text of incomplete?.text.split('\n') ?? []) if (text) lines.push([text, () => search(kind)]);
    if (unchecked?.bad && unchecked.text) lines.push([unchecked.text, checkUpdates]);
    const shown = JSON.stringify(lines.map(([text]) => text));
    if (!node || node.dataset.shown === shown) return;
    node.dataset.shown = shown;
    node.replaceChildren(...lines.map(([text, retry]) => listProblem(doc, text, retry)));
  }
  function listFeedback(text: string) {
    listErrorText = text; paintListProblems();
    if (text) workspace?.onLoadError(text);
  }
  /** The console's common hint (ui/hover-hint.ts): `title` alone, or a heading over `text`. */
  function attachHint(el: HTMLElement, title: string, text?: string): void;
  function attachHint(el: HTMLElement, title: () => string): void;
  function attachHint(el: HTMLElement, title: string | (() => string), text?: string) {
    if (typeof title === 'function') el.addEventListener('pointerover', () => { el.title = title(); }, { signal });
    else if (text) explain(el, title, text);
    else el.title = title;
  }
  /**
   * A sidebar row keeps its explanation behind a question mark after its name (see `sidebarName`), shown while the row is hovered;
   * hovering the mark opens it, and a click on the mark does not press the row.
   */
  function helpMark(row: HTMLElement, title: string, text: string) {
    row.setAttribute('aria-description', plainHint(text));
    const mark = ui.h('span', 'extension-tag-help'); mark.append(icon(doc, 'help'));
    attachHint(mark, title, text);
    mark.addEventListener('click', event => event.stopPropagation(), { signal });
    return mark;
  }
  /** Each sidebar row's `sidebarName` controls, by row, for the redraw and the resize below. */
  const hints = new WeakMap<Element, { show: () => void; reset: () => void; width: number }>();
  /** Where the pointer last was over the sidebar's tags, while it is there. */
  let tagPointer: { x: number; y: number } | undefined;
  /** A hovered name whose width changes (the window or the sidebar resized) is measured again. */
  const hintedResize = doc.defaultView?.ResizeObserver ? new doc.defaultView.ResizeObserver(entries => {
    for (const { target } of entries) {
      if (!target.isConnected) { hintedResize!.unobserve(target); continue; }
      const row = target.parentElement, hint = row && hints.get(row);
      if (hint && Math.abs(target.getBoundingClientRect().width - hint.width) > 0.5) { hint.reset(); hint.show(); }
    }
  }) : undefined;
  signal.addEventListener('abort', () => hintedResize?.disconnect());
  /**
   * A sidebar row's name. It wraps between words and never inside one: each word is an `extension-tag-word`, and a
   * word wider than the row ends in an ellipsis, so a one-word name stays on one line. Chinese and Japanese, which
   * have no spaces, wrap between characters.
   *
   * With a hint, a question mark follows the last word while the row is hovered or focused. When that line has no room
   * for it the last word alone is cut shorter, so no other word moves. The last word of Chinese or Japanese is its
   * last character, with more taken from the same line when one is too little to cut.
   */
  function sidebarName(row: HTMLElement, label: string, hint?: string) {
    // px: the mark (16) and its 2px margin (styles.css `.extension-tag-help`), and an ellipsis of at most one em of the 11.5px sidebar font
    const ELLIPSIS_AND_MARK = 16 + 2 + 11.5;
    const byCharacter = (text: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
    const tokens = label.trim().split(/(\s+)/), last = tokens.pop() ?? '';
    const name = ui.h('span', 'extension-tag-name'), word = ui.h('span', 'extension-tag-word'), head = doc.createTextNode('');
    for (const token of tokens) name.append(/\s/.test(token) || byCharacter(token) ? token : ui.h('span', 'extension-tag-word', token));
    const characters = byCharacter(last), cut = characters ? last.length - (Array.from(last).pop()?.length ?? 0) : 0;
    const split = (at: number) => { head.data = last.slice(0, at); word.textContent = last.slice(at); };
    split(cut);
    if (!hint) {
      name.append(head, word);
      // Without a hint the full name pops up only when a word of it is cut.
      attachHint(row, () => [...name.querySelectorAll<HTMLElement>('.extension-tag-word')].some(w => w.scrollWidth > w.clientWidth) ? label : '');
      return name;
    }
    const tail = ui.h('span', 'extension-tag-tail');
    tail.append(word, helpMark(row, label, hint));
    name.append(head, tail);
    const show = () => {
      if (row.classList.contains('is-hinting')) return;
      // Measured with the mark still hidden: the room from the last word's start to the name's right edge.
      const range = doc.createRange();
      const topAt = (i: number) => { range.setStart(head, i); range.setEnd(head, i + 1); return range.getBoundingClientRect().top; };
      const right = name.getBoundingClientRect().right;
      let at = cut, room = right - word.getBoundingClientRect().left;
      // Never a character from the line above.
      for (; characters && room < ELLIPSIS_AND_MARK && at > 0;) {
        const step = /[\uDC00-\uDFFF]/.test(last[at - 1]) ? 2 : 1;
        if (Math.abs(topAt(at - step) - word.getBoundingClientRect().top) > 2) break;
        split(at -= step); room = right - word.getBoundingClientRect().left;
      }
      row.classList.add('is-hinting');
      control.width = name.getBoundingClientRect().width; hintedResize?.observe(name);
      const tailWidth = tail.getBoundingClientRect().width;
      if (tailWidth > room) word.style.maxWidth = `${Math.max(0, Math.floor(room - (tailWidth - word.getBoundingClientRect().width)) - 1)}px`;
    };
    const reset = () => { row.classList.remove('is-hinting'); word.style.removeProperty('max-width'); split(cut); };
    const hide = () => { if (!row.matches(':hover, :focus-visible')) { hintedResize?.unobserve(name); reset(); } };
    const control = { show, reset, width: 0 };
    hints.set(row, control);
    row.addEventListener('pointerenter', show, { signal }); row.addEventListener('pointerleave', hide, { signal });
    row.addEventListener('focus', () => { if (row.matches(':focus-visible')) show(); }, { signal }); row.addEventListener('blur', hide, { signal });
    return name;
  }
  /** 标签:悬停显示说明,侧栏里(`helpMark`)改由名字旁的问号显示。给了 `onToggle` 就是筛选按钮,点它不打开卡片。 */
  function tagChip(id: string, opts?: { active?: boolean; count?: number; onToggle?: () => void; helpMark?: boolean; bareHint?: boolean }) {
    const tag = marketIndex.tags[id];
    const el = ui.h(opts?.onToggle ? 'button' : 'span', 'extension-tag' + (tag.style ? ' is-' + tag.style : '') + (opts?.active ? ' is-active' : ''));
    el.append(opts?.helpMark ? sidebarName(el, tag.label, tag.hint) : ui.h('span', 'extension-tag-name', tag.label));
    // `bareHint`: the hint is the explanation alone, without repeating the tag's name.
    if (!opts?.helpMark && tag.hint) attachHint(el, opts?.bareHint ? '' : tag.label, tag.hint);
    if (opts?.count !== undefined) el.append(ui.h('span', 'extension-tag-count', String(opts.count)));
    const toggle = opts?.onToggle;
    if (toggle) {
      (el as HTMLButtonElement).type = 'button'; el.setAttribute('aria-pressed', String(!!opts?.active));
      el.addEventListener('click', event => { event.stopPropagation(); toggle(); }, { signal });
      el.addEventListener('keydown', event => event.stopPropagation(), { signal });
    }
    return el;
  }
  function badge(cls: string, mark: Parameters<typeof icon>[1], label: string, hint: string) { const el = ui.h('span', cls); el.append(icon(doc, mark), ui.h('span', '', label)); attachHint(el, label, hint); return el; }
  const officialBadge = () => badge('extension-official-badge', 'cortico', S.officialRelease, S.officialHint);
  const certifiedBadge = () => badge('extension-certified-badge', 'shield-check', S.certified, S.certifiedHint);
  const newBadge = () => badge('extension-new-badge', 'sparkles', S.newLabel, S.newHint(marketIndex.newDays ?? 14));
  /** 一个包的全部徽标。 */
  function badgesOf(hit: SearchHitView) {
    return [
      ...(hit.certified ? [certifiedBadge()] : []),
      ...(hit.official ? [officialBadge()] : []),
      ...(hit.isNew ? [newBadge()] : []),
    ];
  }
  /** 列表回来之前不知道本机平台,先当装得上。 */
  const osSupported = (os?: readonly string[]) => !platform || osAllowed(os, platform);
  /** 平台标记;本机装不上时带 `is-unsupported`。 */
  function osBadge(os: readonly string[]) {
    const el = ui.h('span', 'extension-os' + (osSupported(os) ? '' : ' is-unsupported'));
    el.append(icon(doc, 'monitor'), ui.h('span', '', osText(os)));
    return el;
  }
  /** 装在别的设备上的包,在安装按钮的位置只放一个标记:悬停或聚焦说明装在哪台、去哪里更新和卸载。 */
  function deviceMark(world: RemoteWorldView): HTMLButtonElement {
    const el = ui.h('button', 'extension-get is-installed is-mark') as HTMLButtonElement; el.type = 'button';
    const label = S.onDevice(deviceName(world.hub));
    el.setAttribute('aria-label', label); attachHint(el, label, S.onDeviceNote); el.append(icon(doc, 'monitor-check'));
    return el;
  }
  /** 高级搜索里填了的条件;发布时间换算成最早日期。 */
  function advancedFilters(state: CategoryState): Partial<ArrangeOptions> {
    return {
      author: state.author, keyword: state.keyword, license: state.license, minDownloads: state.minDownloads,
      ...(state.sinceDays ? { publishedSince: new Date(Date.now() - state.sinceDays * 86_400_000).toISOString() } : {}),
    };
  }
  /** 「清除筛选」清搜索词、标签、徽标筛选与高级搜索,保留注意事项的排除。 */
  const filtersActive = (state: CategoryState) => !!((state.catalogCategory !== 'all' || state.installation !== 'all') || state.filter.trim() || state.tags.length || state.officialOnly || state.certifiedOnly || state.newOnly || state.platform || state.author.trim() || state.keyword.trim() || state.license.trim() || state.sinceDays || state.minDownloads);
  /** A package's name as the market shows it everywhere: the index's display name, else an installed copy's, else its package name. */
  const hitTitle = (hit: SearchHitView) => { const local = installed.find(item => item.name === hit.name); return hit.displayName ?? local?.metadata?.displayName ?? local?.label ?? hit.name; };
  function clearFilters(keepQuery = false, category: CatalogCategory = 'all', certified = false, newOnly = false, chosen: { tags?: string[]; officialOnly?: boolean } = {}) {
    Object.assign(states[kind], { catalogCategory: category, installation: 'all', filter: keepQuery ? states[kind].filter : '', tags: chosen.tags ?? [], officialOnly: chosen.officialOnly ?? false, certifiedOnly: certified, newOnly, platform: '', author: '', keyword: '', license: '', sinceDays: 0, minDownloads: 0, page: 0 });
    save(); render();
  }
  const tagLabel = (id: string) => marketIndex.tags[id]?.label;
  /** 没有结果时的说明;搜索词在去掉其他筛选后有结果,就说有几个并给出一键清除。 */
  function emptyMarket(state: CategoryState): HTMLElement {
    if (!state.fetched) return ui.placeholder(S.searching);
    const all = catalogHits(state).map(named);
    if (!catalogHits(state, true).length) return ui.placeholder(registry ? S.noPackagesAt(registry) : S.noPackages);
    const elsewhere = state.filter.trim() ? arrangeHits(all, { filter: state.filter, tagLabel, sort: state.sort, hideInstalled: false, page: 0, pageSize: 1 }).matched : 0;
    if (!elsewhere) return noResult();
    const box = noResult(ui.h('p', 'extension-empty-note', S.hitsElsewhere(elsewhere)), ui.button(S.clearOtherFilters, { onClick: () => clearFilters(true) }));
    box.classList.add('extension-hits-elsewhere');
    return box;
  }
  /** Nothing matches: the Cortico mark, the line beneath, and whatever else the case adds below. */
  function noResult(...more: HTMLElement[]) {
    const box = ui.h('div', 'extension-empty'); box.append(brandMark(doc, 'extension-empty-mark'), ui.h('p', '', S.noHits), ...more);
    return box;
  }
  /** 注意事项 only exclude: the notice and warning tags, and after them the plain tags that pick no category. */
  const isExclusion = (id: string) => { const tag = marketIndex.tags[id]; return !!tag && (tag.style === 'notice' || tag.style === 'warning' || (!tag.style && !isFunctionTag(marketIndex.categories, id))); };
  /** 类别的名字:「全部」「其他」是自己的，其余按索引 */
  const categoryName = (id: CatalogCategory) => id === 'all' || id === 'other' ? S.catalogCategories[id] : marketIndex.categories?.find(entry => entry.id === id)?.label ?? id;
  const inCategory = (tags: readonly string[] | undefined, id: CatalogCategory) => inCatalogCategory(marketIndex.categories, tags, id);
  function toggleTag(id: string) {
    const state = states[kind];
    state.tags = state.tags.includes(id) ? state.tags.filter(t => t !== id) : [...state.tags, id];
    state.page = 0; renderMarket(); save();
  }
  /** Excluding a tag drops it from the selection and is kept across sessions. */
  function toggleExclude(id: string) {
    const state = states[kind];
    exclusions = exclusions.includes(id) ? exclusions.filter(t => t !== id) : [...exclusions, id]; saveExclusions();
    state.tags = state.tags.filter(t => t !== id);
    state.page = 0; renderMarket(); save();
  }
  /** A tag on a card: a 注意事项 strikes through and shows a grey eye on hover, and a click excludes it; any other tag adds to the selection within the current category. */
  function cardTag(id: string) {
    if (isExclusion(id)) {
      const chip = tagChip(id, { onToggle: () => toggleExclude(id) });
      chip.classList.add('is-exclusion'); chip.setAttribute('aria-label', S.excludeTag(tagLabel(id) ?? id));
      return chip;
    }
    const state = states[kind];
    return tagChip(id, { active: state.tags.includes(id), onToggle: () => toggleTag(id) });
  }
  const warningsHidden = () => { const warnings = warningTags(); return !!warnings.length && warnings.every(id => exclusions.includes(id)); };
  /** The toolbar's warning switch: excludes every warning tag at once, or lets them all back. */
  function toggleWarnings() {
    const warnings = warningTags(), all = warnings.every(id => exclusions.includes(id));
    exclusions = all ? exclusions.filter(id => !warnings.includes(id)) : [...new Set([...exclusions, ...warnings])]; saveExclusions();
    const state = states[kind]; state.tags = state.tags.filter(id => !exclusions.includes(id)); state.page = 0; renderMarket(); save();
  }
  /** 「+N」自己也要落在第二行,放不下就再多收一个。 */
  function foldTags(row: HTMLElement) {
    row.querySelector('.extension-tag-more')?.remove();
    const top = (el: Element) => el.getBoundingClientRect().top - row.getBoundingClientRect().top;
    const opened = row.classList.contains('is-open');
    row.classList.remove('is-open');
    const from = row.getBoundingClientRect().height;
    row.style.maxHeight = '';
    const chips = [...row.children] as HTMLElement[];
    for (const chip of chips) chip.inert = false;
    const lines = [...new Set(chips.map(top))].sort((a, b) => a - b);
    if (lines.length <= 2) { row.classList.remove('is-folded'); return; }
    const more = ui.h('button', 'extension-tag extension-tag-more') as HTMLButtonElement; more.type = 'button';
    let cut = chips.findIndex(chip => top(chip) > lines[1]);
    for (; cut > 0; cut--) {
      more.textContent = '+' + (chips.length - cut);
      row.insertBefore(more, chips[cut]);
      if (top(more) <= lines[1]) break;
    }
    const folded = top(more) + more.getBoundingClientRect().height;
    row.classList.add('is-folded');
    chips.forEach((chip, index) => { chip.inert = index >= cut; });
    if (opened) { row.style.maxHeight = from + 'px'; void row.offsetHeight; }
    row.style.maxHeight = folded + 'px';
    more.setAttribute('aria-label', S.moreTags(chips.length - cut));
    more.addEventListener('click', event => {
      event.stopPropagation();
      more.remove(); row.classList.add('is-open');
      for (const chip of chips) chip.inert = false;
      chips[cut]?.focus({ preventScroll: true });
      row.style.maxHeight = row.scrollHeight + 'px';
    }, { signal });
    more.addEventListener('keydown', event => event.stopPropagation(), { signal });
  }
  function describeSection(describe?: ExtensionDescribeView): { title: string; el: HTMLElement } | null {
    if (!describe) return null;
    const section = ui.h('section', 'extension-describe');
    const firstSentence = (text: string) => (text.match(/^[^。！？.!?\n]+[。！？.!?]?/)?.[0] ?? text).trim();
    const toolList = (tools: readonly ToolDescribeView[]) => {
      const list = ui.h('div', 'extension-tool-list');
      for (const tool of tools) {
        const row = ui.h('details', 'extension-tool');
        const summary = ui.h('summary');
        const head = ui.h('span', 'extension-tool-head'); head.append(ui.h('code', '', tool.name));
        for (const tag of tool.tags) { const chip = ui.h('span', 'extension-tool-tag', S.toolTagNames[tag as keyof typeof S.toolTagNames] ?? tag); chip.dataset.tag = tag; head.append(chip); }
        summary.append(head, ui.h('span', 'extension-tool-brief', tool.summary ?? firstSentence(tool.description)), ui.h('span', 'chev'));
        const full = ui.h('div', 'extension-tool-full');
        if (tool.summary) full.append(ui.h('p', 'extension-tool-summary', tool.summary));
        full.append(ui.h('span', 'extension-tool-label', S.modelDescription), ui.h('p', '', tool.description));
        row.append(summary, full); list.append(row);
      }
      return list;
    };
    // Headed like the information tab's 简介; a count follows the title.
    const heading = (text: string, count?: number) => { const h = ui.h('h4', 'extension-detail-heading-note', text); if (count !== undefined) h.append(ui.h('span', 'extension-describe-count', String(count))); return h; };
    if (describe.provider) {
      const p = describe.provider;
      section.append(ui.kv([
        { k: S.protocol, v: inList(...p.protocols) || '—' },
        { k: S.authLabel, v: inList(...p.auth.map(a => S.authNames[a])) || '—' },
        { k: S.runsOn, v: p.local ? S.runsLocal : S.runsCloud },
        { k: S.inputLabel, v: inList(...p.input.map(i => S.inputNames[i])) || '—' },
      ]));
      return { title: S.sectionProvider, el: section };
    } else if (describe.bot) {
      const b = describe.bot;
      const worlds = ui.h('div', 'extension-tag-row'); for (const id of b.worlds) worlds.append(ui.h('span', 'extension-tag', id));
      section.append(heading(S.botWorlds, b.worlds.length), worlds);
      if (b.memory) section.append(heading(S.memory), ui.h('p', 'extension-describe-text', `${b.memory.name}${S.metaSeparator}${b.memory.form}`));
      if (describe.tools?.length) section.append(heading(S.personaTools, describe.tools.length), toolList(describe.tools));
      return { title: S.sectionBot, el: section };
    } else {
      if (!describe.tools?.length && !describe.events?.length) return null;
      if (describe.tools?.length) section.append(heading(S.toolsHeading, describe.tools.length), toolList(describe.tools));
      if (describe.events?.length) {
        const shown = 8, events = describe.events;
        const list = ui.h('div', 'extension-event-list');
        const row = (event: EventDescribeView) => { const el = ui.h('div', 'extension-event'); el.append(ui.h('code', '', event.type), ui.h('span', 'extension-event-text', event.description)); return el; };
        list.append(...events.slice(0, shown).map(row));
        section.append(heading(S.eventsHeading, events.length), list);
        if (events.length > shown) {
          const more = ui.button(S.showAll(events.length), { size: 'sm', onClick: () => {
            const added = events.slice(shown).map(row);
            resize(section, () => { list.append(...added); more.remove(); }, { duration: cssMs(section, '--motion-slow', 280), arriving: added });
          } });
          more.classList.add('extension-describe-more'); section.append(more);
        }
      }
    }
    return { title: S.sectionWorld, el: section };
  }
  function promptsSection(describe?: ExtensionDescribeView): { title: string; el: HTMLElement } | null {
    if (!describe?.prompts?.length) return null;
    const section = ui.h('section', 'extension-describe extension-prompts');
    // One prompt is just its text under the tab; several each get their title, with the key after it.
    const titled = describe.prompts.length > 1;
    for (const prompt of describe.prompts) {
      if (titled) { const head = ui.h('h4', 'extension-detail-heading-note', prompt.title); head.append(ui.h('code', '', prompt.key)); section.append(head); }
      section.append(ui.h('pre', 'extension-prompt-body', prompt.content));
    }
    return { title: S.promptsTabWorld, el: section };
  }
  /** 统计项。给了 `title` 才有悬停,`detail` 是悬停里的完整读数。 */
  function stat(kind: string, parts: Array<SVGSVGElement | string>, title?: string, detail?: string) {
    const el = ui.h('span', 'extension-stat extension-stat-' + kind);
    for (const part of parts) el.append(typeof part === 'string' ? ui.h('span', '', part) : part);
    if (title) { el.tabIndex = 0; attachHint(el, title, detail); }
    return el;
  }
  /** 喜欢 / 不喜欢:再点同一个是撤回,点另一个是改票;按回应刷新所有显示这个包评分的地方。 */
  function votes(name: string, rating: RatingView) {
    const el = ui.h('span', 'extension-votes'); el.dataset.voteFor = name;
    for (const value of ['up', 'down'] as const) {
      const count = value === 'up' ? rating.up : rating.down, mine = rating.mine === value;
      const button = ui.h('button', 'extension-stat extension-vote' + (mine ? ' is-mine' : '')) as HTMLButtonElement; button.type = 'button';
      button.append(icon(doc, value === 'up' ? 'vote-up' : 'vote-down'), ui.h('span', '', ui.fmt.count(count)));
      button.setAttribute('aria-pressed', String(mine)); button.setAttribute('aria-label', value === 'up' ? S.like : S.dislike);
      button.addEventListener('click', event => { event.stopPropagation(); void vote(name, rating, mine ? null : value, button.closest('.extension-detail, .extension-market-card')!, value); }, { signal });
      button.addEventListener('keydown', event => event.stopPropagation(), { signal });
      el.append(button);
    }
    return el;
  }
  async function vote(name: string, rating: RatingView, next: 'up' | 'down' | null, scope: Element, direction: 'up' | 'down') {
    const before = { ...rating };
    const apply = (value: RatingView) => { Object.assign(rating, value); if (!value.mine) delete rating.mine; for (const node of doc.querySelectorAll<HTMLElement>('[data-vote-for]')) if (node.dataset.voteFor === name) node.replaceWith(votes(name, rating)); };
    const optimistic: RatingView = { ...rating, up: rating.up - (rating.mine === 'up' ? 1 : 0) + (next === 'up' ? 1 : 0), down: rating.down - (rating.mine === 'down' ? 1 : 0) + (next === 'down' ? 1 : 0) };
    if (next) optimistic.mine = next; else delete optimistic.mine;
    apply(optimistic);
    try { apply(await withGithub(() => post<RatingView>('/api/extensions/vote', { name, vote: next }, { signal }))); }
    catch (error) { if (signal.aborted) return; apply(before); if (!needsLogin(error)) controlProblem('vote:' + name, () => (scope.isConnected ? scope : marketControl(name)?.closest('.extension-market-card'))?.querySelector(`[data-vote-for] button[aria-label="${CSS.escape(direction === 'up' ? S.like : S.dislike)}"]`), S.voteFailed(errText(error))); }
  }
  /** 服务端回 428:这个操作要先登录 GitHub。 */
  const needsLogin = (error: unknown) => (error as { status?: number }).status === 428;
  /** 投票、评论这类要 GitHub 账号的请求:没登录时先走登录,登上后重发一次;取消登录时原样抛出 428。 */
  async function withGithub<T>(request: () => Promise<T>): Promise<T> {
    try { return await request(); }
    catch (error) { if (!needsLogin(error) || !await signIn()) throw error; return request(); }
  }
  /** 本机登录的 GitHub 账号,第一次用到时取;登录、退出后换成新值。 */
  let github: Promise<GithubAccountView> | null = null;
  const githubAccount = () => github ??= get<GithubAccountView>('/api/extensions/github', { signal });
  /** 正在进行的设备码登录,同一时间只开一个。 */
  let signingIn: Promise<boolean> | null = null;
  const wait = (ms: number) => new Promise<void>(resolve => { lifecycle.timeout(resolve, ms); });
  /** GitHub 设备码登录:显示码与验证页,按 `interval` 查账号直到登上。登上返回 true;关掉抽屉、过期或出错返回 false。 */
  function signIn(anchor?: Element): Promise<boolean> {
    return signingIn ??= (async () => {
      const box = ui.h('div', 'extension-login');
      // 底部的状态行：等待时一颗慢慢呼吸的黄灯；出错、过期时整个对话框换成带「重试」的说明
      const status = ui.h('div', 'extension-login-status'); status.setAttribute('role', 'status');
      const word = ui.h('span');
      status.append(ui.h('span', 'navdot warn'), word);
      const handle = ui.drawer(S.githubLoginTitle, box);
      const card = box.closest('.modalcard'); card?.classList.add('extension-login-card');
      /** 走一次登录：登上返回 true，对话框关掉返回 false，出错、过期时返回原因。 */
      const attempt = async (): Promise<boolean | string> => {
        word.textContent = S.githubRequesting;
        box.replaceChildren(status);
        const code = await post<DeviceCodeView>('/api/extensions/github/login', undefined, { signal });
        // 说明里的「GitHub」就是验证页的外链(各语言的说明都含这个词)
        const link = ui.h('a', 'extension-login-link'); link.href = code.verificationUri; link.target = '_blank'; link.rel = 'noopener noreferrer';
        link.append('GitHub', icon(doc, 'external'));
        const step = ui.h('p', 'extension-login-step'), at = S.githubStep.indexOf('GitHub');
        step.append(...at < 0 ? [S.githubStep, ' ', link] : [S.githubStep.slice(0, at), link, S.githubStep.slice(at + 'GitHub'.length)]);
        const row = ui.h('div', 'extension-login-code');
        row.append(ui.h('code', '', code.userCode), copyIcon(code.userCode));
        word.textContent = S.githubWaiting;
        box.prepend(step, row);
        const deadline = Date.now() + code.expiresIn * 1000;
        while (box.isConnected && !signal.aborted && Date.now() < deadline) {
          await wait(Math.max(1, code.interval) * 1000);
          if (!box.isConnected || signal.aborted) break;
          const account = await get<GithubAccountView>('/api/extensions/github', { signal });
          if (account.login) { github = Promise.resolve(account); refreshAccounts(); handle.dispose(); return true; }
        }
        return box.isConnected && !signal.aborted ? S.githubExpired : false;
      };
      try {
        for (;;) {
          const outcome = await attempt().catch((error: unknown) => readable(errText(error)));
          if (typeof outcome === 'boolean') return outcome;
          if (!box.isConnected || signal.aborted) return false;
          if (anchor && !box.querySelector('.extension-login-code')) { handle.dispose(); problems.show(anchor, outcome); return false; }
          const again = await new Promise<boolean>(resolve => {
            const gone = new win.MutationObserver(() => { if (!box.isConnected) { gone.disconnect(); resolve(false); } });
            gone.observe(doc.body, { childList: true, subtree: true });
            signal.addEventListener('abort', () => { gone.disconnect(); resolve(false); }, { once: true });
            box.replaceChildren(listProblem(doc, outcome, async () => { gone.disconnect(); resolve(true); }));
          });
          if (!again) return false;
        }
      } finally { signingIn = null; }
    })();
  }
  async function signOut(anchor: Element) {
    try { await post('/api/extensions/github/logout', undefined, { signal }); github = Promise.resolve({}); refreshAccounts(); }
    catch (error) { if (!signal.aborted) problems.show(anchor, errText(error)); }
  }
  function accountSlot() {
    const slot = ui.h('span', 'extension-github-account'); slot.dataset.githubAccount = '';
    void githubAccount().then(account => {
      if (signal.aborted) return;
      if (account.login) {
        const out = ui.button(S.githubLogout, { size: 'sm', onClick: () => void signOut(out) });
        slot.replaceChildren(githubAvatar(account.login, account.avatar), ui.h('span', 'extension-github-login', '@' + account.login), out);
      } else {
        const login = ui.button(S.githubLogin, { size: 'sm', onClick: () => void signIn(login) });
        login.classList.add('extension-github-signin'); login.prepend(icon(doc, 'github'));
        slot.replaceChildren(login);
      }
    }, error => {
      if (signal.aborted) return;
      github = null;
      const retry = ui.button(S.githubRetry, { size: 'sm', onClick: async () => {
        const lock = ui.disable(retry);
        try { await githubAccount(); refreshAccounts(); }
        catch (error) { github = null; if (!signal.aborted) problems.show(retry, errText(error)); }
        finally { lock.dispose(); }
      } });
      retry.prepend(icon(doc, 'alert')); retry.setAttribute('aria-description', errText(error));
      retry.addEventListener('pointerenter', () => problems.show(retry, errText(error)), { once: true, signal });
      slot.replaceChildren(retry);
    });
    return slot;
  }
  const refreshAccounts = () => { for (const node of doc.querySelectorAll<HTMLElement>('[data-github-account]')) node.replaceWith(accountSlot()); };
  /** GitHub 头像;地址不是 https 或取不到时显示账号首字母。 */
  function githubAvatar(login: string, src?: string) {
    const el = ui.h('span', 'extension-github-avatar', login.slice(0, 1).toUpperCase());
    if (src && /^https:\/\//.test(src)) {
      const image = ui.h('img'); image.alt = ''; image.src = src; image.loading = 'lazy';
      image.addEventListener('error', () => image.remove(), { signal });
      el.append(image);
    }
    return el;
  }
  /** 评论数;给了 `open` 时可点。 */
  function commentCount(name: string, rating: RatingView, open?: () => void) {
    const parts = [icon(doc, 'message'), ui.fmt.count(rating.comments)];
    if (!open) { const el = stat('comments', parts); el.dataset.commentsFor = name; return el; }
    const button = ui.h('button', 'extension-stat extension-stat-comments') as HTMLButtonElement; button.type = 'button'; button.dataset.commentsFor = name;
    for (const part of parts) button.append(typeof part === 'string' ? ui.h('span', '', part) : part);
    button.setAttribute('aria-label', S.comments);
    button.addEventListener('click', event => { event.stopPropagation(); open(); }, { signal });
    button.addEventListener('keydown', event => event.stopPropagation(), { signal });
    return button;
  }
  /** 近 30 天下载量;悬停看累计、30 天、7 天。 */
  const downloadsStat = (hit: SearchHitView) => stat('downloads', [icon(doc, 'download'), ui.fmt.count(hit.downloads.month)], S.fieldDownloads, downloadsText(hit));
  /** 最近更新:最新版本的发布时间,今年的只写月-日,悬停给完整日期。 */
  const dateStat = (date: string) => stat('date', [icon(doc, 'calendar'), date.slice(0, 4) === String(new Date().getFullYear()) ? date.slice(5, 10) : date.slice(0, 10)], S.updated, date.slice(0, 10));
  function copyIcon(text: string) {
    const button = ui.copyButton(text, { size: 'sm' });
    button.replaceChildren(icon(doc, 'copy')); button.classList.add('extension-icon-button');
    button.setAttribute('aria-label', COMMON.copy); attachHint(button, COMMON.copy);
    return button;
  }
  function commentBody(text: string) {
    const body = ui.h('div', 'extension-comment-body'); body.append(renderMarkdown(doc, text));
    for (const pre of body.querySelectorAll('pre')) {
      const block = ui.h('div', 'extension-codeblock'); pre.replaceWith(block);
      // An empty code block has nothing to copy.
      block.append(pre, ...(pre.textContent?.trim() ? [copyIcon(pre.textContent)] : []));
    }
    return body;
  }
  function insertTextBlock(input: HTMLTextAreaElement) {
    const { selectionStart: start, selectionEnd: end, value } = input;
    const before = value.slice(0, start), picked = value.slice(start, end);
    const lead = before && !before.endsWith('\n') ? '\n' : '';
    const open = lead + '```markdown\n';
    input.value = before + open + picked + '\n```\n' + value.slice(end);
    input.focus(); input.selectionStart = input.selectionEnd = start + open.length + picked.length;
  }
  function textBlockButton(input: HTMLTextAreaElement) {
    const button = ui.h('button', 'btn sm extension-insert-code') as HTMLButtonElement; button.type = 'button';
    button.append(icon(doc, 'square-code')); button.setAttribute('aria-label', S.insertTextBlock); attachHint(button, S.insertTextBlock);
    button.addEventListener('click', () => insertTextBlock(input), { signal });
    return button;
  }
  /** Each folded comment's body, measured again whenever its box changes (attached, the column resized, an image loaded). */
  const commentFits = new WeakMap<Element, () => void>();
  let commentSizes: ResizeObserver | undefined;
  /**
   * A comment taller than COMMENT_CLAMP_PX by more than COMMENT_SLACK_PX shows its first COMMENT_CLAMP_PX, fading out, with a
   * text button that opens it whole and folds it again; a fold that leaves the comment's top above its scrolled view scrolls back to it.
   */
  function foldable(el: HTMLElement, body: HTMLElement) {
    const toggle = ui.h('button', 'extension-comment-toggle', S.commentExpand) as HTMLButtonElement; toggle.type = 'button'; toggle.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    let open = false;
    const paint = () => {
      const long = body.scrollHeight > COMMENT_CLAMP_PX + COMMENT_SLACK_PX;
      const folded = long && !open;
      body.classList.toggle('is-folded', folded); body.style.maxHeight = folded ? `${COMMENT_CLAMP_PX}px` : '';
      toggle.hidden = !long; toggle.textContent = open ? S.commentCollapse : S.commentExpand; toggle.setAttribute('aria-expanded', String(open));
    };
    toggle.addEventListener('click', () => {
      resize(body, () => { open = !open; paint(); }, { duration: cssMs(body, '--motion-slow', 280) });
      if (open) return;
      let view = el.parentElement;
      while (view && !/auto|scroll/.test(win.getComputedStyle(view).overflowY)) view = view.parentElement;
      if (view && el.getBoundingClientRect().top < view.getBoundingClientRect().top) el.scrollIntoView({ block: 'start' });
    }, { signal });
    commentFits.set(body, paint);
    if (!commentSizes && typeof win.ResizeObserver === 'function') {
      const observer = new win.ResizeObserver(entries => { for (const entry of entries) commentFits.get(entry.target)?.(); });
      commentSizes = observer; lifecycle.add(() => observer.disconnect());
    }
    commentSizes?.observe(body);
    el.append(toggle);
  }
  function commentItem(comment: CommentView, reply?: (to: CommentView) => void) {
    const el = ui.h('article', 'extension-comment');
    const head = ui.h('div', 'extension-comment-head');
    head.append(githubAvatar(comment.author, comment.avatar), ui.h('b', '', comment.author), ui.h('time', 'muted', comment.createdAt.slice(0, 10)));
    if (reply) { const button = ui.h('button', 'extension-comment-reply') as HTMLButtonElement; button.type = 'button'; button.append(icon(doc, 'reply')); button.setAttribute('aria-label', S.reply); attachHint(button, S.reply); button.addEventListener('click', () => reply(comment), { signal }); head.append(button); }
    const body = commentBody(comment.body);
    el.append(head, body);
    foldable(el, body);
    return el;
  }
  /** 详情里的评论区:新的在前,一次一页;发表要登录 GitHub。 */
  function commentsSection(name: string, rating?: RatingView) {
    const section = ui.h('section', 'extension-comments');
    const heading = ui.h('h4', '', S.comments); if (rating) { const counts = ui.h('span', 'extension-rating'); counts.append(votes(name, rating), commentCount(name, rating)); heading.append(counts); }
    const input = ui.textarea({ placeholder: S.commentPlaceholder, rows: 3 }); input.setAttribute('aria-label', S.commentPlaceholder);
    const list = ui.h('div', 'extension-comment-list');
    /** Where the first page's failed read shows, with a retry: the list has nothing else to show meanwhile. */
    const listStatus = ui.h('div', 'extension-comment-status');
    const submit = ui.button(S.commentSubmit, { variant: 'primary', size: 'sm', onClick: async () => {
      const body = input.value.trim(); if (!body) return;
      const lock = ui.disable(submit, input);
      try {
        const posted = await withGithub(() => post<CommentView>('/api/extensions/comments', { name, body }, { signal }));
        if (signal.aborted) return;
        // A new comment is the newest: it goes first on the first page, which shows.
        input.value = '';
        if (count) count.total++;
        const first = pages[0]; if (first) { first.nodes = [thread(posted), ...first.nodes.filter(node => !node.classList.contains('extension-comment-empty'))]; show(0); }
        countOne();
      } catch (error) { if (!signal.aborted && !needsLogin(error)) problems.show(submit, S.commentFailed(errText(error))); }
      finally { lock.dispose(); }
    } });
    const actions = ui.h('div', 'extension-comment-actions'); actions.append(accountSlot(), textBlockButton(input), submit);
    const composer = ui.h('div', 'extension-comment-composer'); composer.append(input, actions);
    const nav = ui.rowbar(); nav.classList.add('extension-pager', 'extension-comment-pager'); nav.hidden = true;
    const link = ui.h('a', 'extension-discussion-link', S.openDiscussion); link.target = '_blank'; link.rel = 'noopener noreferrer'; link.hidden = true;
    section.append(heading, composer, list, listStatus, nav, link);
    const countOne = () => { if (rating) { rating.comments++; for (const node of doc.querySelectorAll<HTMLElement>('[data-comments-for]')) if (node.dataset.commentsFor === name) node.lastElementChild!.textContent = ui.fmt.count(rating.comments); } };
    /** 顶层评论与它的回复;回复只有一层,都以顶层评论为 `replyTo`。 */
    function thread(top: CommentView) {
      const replies = ui.h('div', 'extension-comment-replies');
      let box: HTMLElement | null = null;
      const open = (to: CommentView) => {
        box?.remove();
        const field = ui.textarea({ placeholder: S.replyPlaceholder(to.author), rows: 2 }); field.setAttribute('aria-label', S.replyPlaceholder(to.author));
        if (to !== top) field.value = '@' + to.author + ' ';
        const cancel = ui.button(COMMON.cancel, { size: 'sm', onClick: () => { box?.remove(); box = null; } });
        const send = ui.button(S.commentSubmit, { variant: 'primary', size: 'sm', onClick: async () => {
          const body = field.value.trim(); if (!body) return;
          const lock = ui.disable(send, field);
          try {
            const posted = await withGithub(() => post<CommentView>('/api/extensions/comments', { name, body, replyTo: top.id }, { signal }));
            if (signal.aborted) return;
            replies.append(commentItem(posted, open)); box?.remove(); box = null; countOne();
          } catch (error) { if (!signal.aborted && !needsLogin(error)) problems.show(send, S.commentFailed(errText(error))); }
          finally { lock.dispose(); }
        } });
        const row = ui.h('div', 'extension-comment-actions'); row.append(textBlockButton(field), cancel, send);
        box = ui.h('div', 'extension-comment-composer extension-reply-composer'); box.append(field, row);
        replies.after(box); field.focus();
      };
      const el = commentItem(top, open);
      // The first replies, oldest first; more than one beyond those wait behind a button that shows them in place.
      const children = (top.replies ?? []).map(child => commentItem(child, open));
      const shown = children.length > REPLY_PREVIEW + 1 ? children.slice(0, REPLY_PREVIEW) : children;
      replies.append(...shown);
      if (shown.length < children.length) {
        const rest = children.slice(shown.length);
        const expand = ui.h('button', 'extension-comment-more-replies', S.moreReplies(rest.length)) as HTMLButtonElement; expand.type = 'button';
        expand.addEventListener('click', () => {
          resize(replies, () => expand.replaceWith(...rest), { duration: cssMs(replies, '--motion-slow', 280), arriving: rest });
          rest[0].querySelector<HTMLElement>('.extension-comment-reply')?.focus({ preventScroll: true });
        }, { signal });
        replies.append(expand);
      }
      el.append(replies);
      return el;
    }
    /**
     * The pages read so far, each kept as drawn (an open reply, a comment opened whole stay as they were) with the cursor
     * to the one after it. How many pages there are comes from the count and the page size the list gives; from a Core
     * that gives no page size, only once a page comes without a cursor, and until then the pager shows only the page.
     */
    const pages: Array<{ nodes: HTMLElement[]; next?: string }> = [];
    /**
     * The page being read, if any: its 下一页 stays off meanwhile, however often the pager is drawn again. `shows` counts
     * the pages shown, so a page that comes after the user turned to another one does not take its place.
     */
    let at = 0, shows = 0, reading: number | undefined, nextButton: HTMLButtonElement | undefined;
    let count: { total: number; size: number } | undefined;
    function paintNav() {
      const end = pages.findIndex(page => !page.next);
      const last = end >= 0 ? end : count ? Math.max(0, Math.ceil(count.total / count.size) - 1) : undefined;
      nav.hidden = last === 0; nav.replaceChildren(ui.h('span', 'grow'));
      nextButton = pageButtons(nav, at, last, index => void turn(index));
      if (reading === at + 1) nextButton.disabled = true;
    }
    function show(index: number) {
      const shown = list.hasChildNodes(), nodes = pages[index]!.nodes;
      at = index; shows++;
      if (shown) resize(list, () => list.replaceChildren(...nodes), { duration: cssMs(list, '--motion-slow', 280), arriving: nodes });
      else list.replaceChildren(...nodes);
      paintNav();
      // The pager is under the list: a page read from it starts at its first comment.
      if (!shown) return;
      let view = section.parentElement;
      while (view && !/auto|scroll/.test(win.getComputedStyle(view).overflowY)) view = view.parentElement;
      if (view && list.getBoundingClientRect().top < view.getBoundingClientRect().top) list.scrollIntoView({ block: 'start', behavior: motionLevel(win) === 'low' ? 'instant' : 'smooth' });
    }
    /** Shows page `index`: from what was read, or read now from the page before it (the current page keeps showing meanwhile). */
    async function turn(index: number) {
      if (pages[index]) { show(index); return; }
      const cursor = index ? pages[index - 1]?.next : undefined;
      if ((index && !cursor) || reading !== undefined) return;
      reading = index; if (nextButton) nextButton.disabled = true; listStatus.replaceChildren();
      const from = shows;
      try {
        const data = await get<CommentPageView>('/api/extensions/comments?name=' + encodeURIComponent(name) + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { signal });
        if (signal.aborted) return;
        const nodes = data.comments.map(thread);
        if (!index && !nodes.length) nodes.push(ui.h('p', 'empty-line extension-comment-empty', S.noComments));
        pages[index] = { nodes, ...data.next ? { next: data.next } : {} };
        if (data.pageSize && data.pageSize > 0) count = { total: data.total, size: data.pageSize };
        if (data.discussion && /^https:\/\//.test(data.discussion)) { link.href = data.discussion; link.hidden = false; }
        reading = undefined;
        // Turned to another page meanwhile: that page stays, and the pager now knows the one read.
        if (shows === from) show(index); else paintNav();
      } catch (error) {
        if (signal.aborted) return;
        reading = undefined;
        if (!index) { listStatus.replaceChildren(listProblem(doc, S.commentsLoadFailed(errText(error)), () => turn(0))); return; }
        paintNav();
        if (shows === from && nextButton) problems.show(nextButton, S.commentsLoadFailed(errText(error)));
      }
    }
    void turn(0);
    return section;
  }
  function details(name: string) {
    const item = installed.find(item => item.name === name);
    if (item) { showLocal(item); return; }
    const hit = states[kind].hits.find(hit => hit.name === name);
    if (hit) openDetail(hit, kind);
  }
  /** A package on another device that the market does not list, as far as the device describes it. */
  const hitOf = ({ package: { name } }: RemoteWorldView): SearchHitView & { installed: boolean } =>
    ({ name, version: '', description: '', downloads: {}, dependents: 0, links: {}, installed: true });
  async function worldDetails(id: string): Promise<void> {
    if (detail?.box.isConnected) return;
    const box = openPage();
    const fill = async (): Promise<void> => {
      const loaded = await load();
      if (!box.isConnected) return;
      const item = loaded ? extensionForWorld(id, installed) : undefined;
      if (!item && loaded && capabilities.link) {
        const state = await get<LinkStateView>('/api/link', { signal }).catch(() => undefined);
        if (!box.isConnected) return;
        const elsewhere = state && remoteWorlds(state).find(world => world.id === id);
        if (elsewhere) { setRemote([elsewhere]); showPackage(box, hitOf(elsewhere), kind); return; }
      }
      if (!item) { box.replaceChildren(loaded ? listProblem(doc, S.notInstalled) : listProblem(doc, listErrorText, fill)); return; }
      // The tags, badges and downloads come with the market data.
      showLocal(item, box, states[kind].fetched && !states[kind].messages.market?.bad ? undefined : search(kind));
      if (!item.builtin && item.state !== 'removed') void checkUpdates();
    };
    await fill();
  }
  function renderRestart() {
    const pending = installed.some(item => (item.kind === kind || !item.kind) && item.state === 'pending-restart');
    const button = restartRoot.querySelector<HTMLButtonElement>('.extension-restart');
    if (button) { button.hidden = !pending; button.disabled = busy.size > 0 || restartRoot.classList.contains('is-restarting'); }
  }
  /** The market card's control; an installed package's leads to its row. */
  function getButton(hit: SearchHitView & { installed: boolean }, owner: Category): HTMLButtonElement {
    return installControl(hit, owner, {
      anchor: () => marketGrid.querySelector(`.extension-market-card[data-name="${CSS.escape(hit.name)}"] .extension-get`),
      onInstalled: () => { if (workspace) workspace.reveal(hit.name); else details(hit.name); },
    });
  }
  /**
   * The install control the market cards and the detail page share: install, its progress, an
   * available update, or the installed mark (a link when `onInstalled` is given). Errors open beside
   * the control `anchor` finds; `blocked` keeps an install from starting.
   */
  function installControl(hit: SearchHitView & { installed: boolean }, owner: Category, opts: { anchor: Anchor; onInstalled?: () => void; blocked?: boolean }): HTMLButtonElement {
    const update = updates.get(hit.name), working = busy.has(hit.name), { anchor } = opts;
    if (hit.installed && !update && !working) {
      const done = ui.h('button', 'extension-get is-installed') as HTMLButtonElement; done.type = 'button';
      done.setAttribute('aria-label', S.alreadyInstalled); attachHint(done, S.alreadyInstalled); done.append(icon(doc, 'check'));
      const open = opts.onInstalled;
      if (open) done.addEventListener('click', event => { event.stopPropagation(); open(); }, { signal });
      else done.classList.add('is-mark');
      return done;
    }
    const label = working ? S.progress(hit.installed ? S.updatedAction : S.installedAction, hit.name) : update ? `${S.updateAction} ${S.updateVersions(update.installedVersion, update.latestVersion)}` : owner === 'world' ? S.addToLibrary : S.install;
    const button = ui.h('button', 'extension-get' + (working ? ' is-working' : update ? ' is-update' : '')) as HTMLButtonElement; button.type = 'button';
    button.setAttribute('aria-label', label);
    if (working) {
      const ring = ui.h('span', 'spinner extension-get-ring'); ring.setAttribute('aria-hidden', 'true');
      button.append(ring); button.disabled = true; return button;
    }
    button.append(icon(doc, update ? 'update' : 'download'));
    if (update) {
      button.disabled = !!update.problems.length; attachHint(button, label, update.problems.join('\n') || undefined);
      button.addEventListener('click', event => { event.stopPropagation(); void operate('install', { name: hit.name, version: update.latestVersion }, owner, anchor); }, { signal });
      return button;
    }
    attachHint(button, label);
    button.disabled = !!opts.blocked || !osSupported(hit.os ?? []);
    button.addEventListener('click', async event => {
      event.stopPropagation(); button.disabled = true;
      // A package with risk tags asks first (operate); declined, the button comes back.
      await operate('install', { name: hit.name, version: hit.version }, owner, anchor);
      if (!busy.has(hit.name)) button.disabled = false;
    }, { signal });
    return button;
  }
  /** A card's content height, which its placeholder stands in for while it skips rendering. */
  const contentHeight = (card: HTMLElement) => {
    const style = win.getComputedStyle(card), edge = (name: string) => parseFloat(style.getPropertyValue(name)) || 0;
    return Math.max(0, card.offsetHeight - edge('padding-top') - edge('padding-bottom') - edge('border-top-width') - edge('border-bottom-width'));
  };
  /**
   * Renders the cards in the window now rather than a frame later, so this frame's layout, which a
   * reflow measures, is the one that will show. A rendered card's own height can bring the next one
   * into view. They go back to skipping by themselves once drawn.
   */
  function renderInView() {
    const bottom = scrollerOf(marketGrid)?.getBoundingClientRect().bottom ?? win.innerHeight, shown: HTMLElement[] = [];
    for (const card of marketGrid.querySelectorAll<HTMLElement>(':scope > .extension-market-card')) {
      const box = card.getBoundingClientRect();
      if (box.top >= bottom) break;
      if (box.bottom > 0) { card.classList.add('is-in-view'); shown.push(card); }
    }
    const release = () => { for (const card of shown) card.classList.remove('is-in-view'); };
    win.requestAnimationFrame(() => win.requestAnimationFrame(release));
  }
  /** The market's cards by package, for animating a re-render (see measureReflow): cards that go leave
   * sideways first, then the rest close up. */
  const measureCards = () => marketGrid?.isConnected ? measureReflow(marketGrid, ':scope > .extension-market-card', card => card.dataset.name) : undefined;
  /**
   * Where the market was for each filter combination seen in this window (category, tags, exclusions, search,
   * sort, installation, advanced search): the card at the top of the list, by name and by its index in the
   * results, and how far it sat below the list's top. Coming back to a combination (a tag clicked by mistake,
   * then dropped; a search cleared) opens its page with that card where it was; a new one starts at the top.
   * Kept in memory only, for the latest PLACE_LIMIT combinations.
   */
  const PLACE_LIMIT = 20;
  const places = new Map<string, { index: number; name: string; offset: number }>();
  let shown: { key: string; page: number; size: number } | undefined;
  const placeKey = (state: CategoryState) => JSON.stringify([kind, state.catalogCategory, state.installation, state.filter.trim(), state.sort, [...state.tags].sort(),
    state.officialOnly, state.certifiedOnly, state.newOnly, state.platform, state.author.trim(), state.keyword.trim(), state.license.trim(), state.sinceDays, state.minDownloads, [...exclusions].sort()]);
  /** Notes where the list shows now, under the combination it shows. */
  function rememberPlace() {
    if (!shown) return;
    const box = scrollRoot.getBoundingClientRect();
    // Cards under the pinned 已选 / 已排除 lines are out of sight.
    const top = box.top + (activeBar && !activeBar.hidden ? activeBar.offsetHeight : 0);
    const cards = [...marketGrid.querySelectorAll<HTMLElement>(':scope > .extension-market-card[data-name]')];
    // A grid just rebuilt (see render) has no cards yet: the place noted before it stands.
    if (!cards.length) return;
    const at = cards.findIndex(card => card.getBoundingClientRect().bottom > top);
    places.delete(shown.key);
    places.set(shown.key, at < 0 ? { index: shown.page * shown.size, name: '', offset: 0 }
      : { index: shown.page * shown.size + at, name: cards[at].dataset.name!, offset: cards[at].getBoundingClientRect().top - box.top });
    while (places.size > PLACE_LIMIT) places.delete(places.keys().next().value!);
  }
  /** Puts the remembered card back at its height, or the list at its top when there is none or it has gone. */
  function placeAt(place: { name: string; offset: number } | undefined) {
    const card = place?.name ? [...marketGrid.querySelectorAll<HTMLElement>(':scope > .extension-market-card')].find(el => el.dataset.name === place.name) : undefined;
    if (!card) { scrollRoot.scrollTop = 0; return; }
    scrollRoot.scrollTop += card.getBoundingClientRect().top - scrollRoot.getBoundingClientRect().top - place!.offset;
  }
  /** Cards' heights by package, kept across renders, so a page coming back lays out as it was before its cards draw. */
  const knownHeights = new Map<string, number>();
  /**
   * `toTop`: the list goes back to its top before the motion plays, so every card then in view moves alike.
   * Returns whether the list moved to a combination's place (see places), which a caller keeping its scroll leaves.
   */
  function renderMarket(toTop = false): boolean {
    for (const [control, paint] of detailControls) if (control.isConnected) paint(); else detailControls.delete(control);
    if (!root) { showProblems(); return false; }
    const reflow = measureCards();
    const state = states[kind];
    paintCategories?.();
    const listed = (pool: SearchHitView[]) => pool.filter(hit => inCategory(hit.tags, state.catalogCategory)).map(h => ({ ...named(h), installed: remote.has(h.name) || installed.some(p => p.name === h.name && p.state !== 'removed') })).filter(h => state.installation !== 'installed' || h.installed);
    const hits = listed(catalogHits(state)), unexcluded = listed(catalogHits(state, true));
    // 注意事项 only exclude, so a selection carried over from before holds none of them.
    state.tags = state.tags.filter(id => marketIndex.tags[id] && !isExclusion(id) && !exclusions.includes(id));
    // A changed combination: note where the last one was, and come back to this one's place if it has one.
    const key = placeKey(state), leaving = !!shown && shown.key !== key;
    if (leaving) rememberPlace();
    const back = leaving ? places.get(key) : undefined;
    if (back) state.page = Math.floor(back.index / pageSize());
    const terms = searchTerms(state.filter);
    const arrange: ArrangeOptions = { filter: state.filter, tagLabel, sort: state.sort, trend: currentTrend(), hideInstalled: state.installation === 'available', page: state.page, pageSize: pageSize(), tags: state.tags, officialOnly: state.officialOnly, certifiedOnly: state.certifiedOnly, newOnly: state.newOnly, platform: state.platform, ...advancedFilters(state) };
    const result = arrangeHits(hits, arrange); if (state.fetched) state.page = result.page;
    if (clearButton) { clearButton.disabled = !filtersActive(state); clearButton.setAttribute('aria-description', clearButton.disabled ? S.noFilters : ''); }
    if (licenseList) licenseList.replaceChildren(...[...new Set(hits.map(h => h.license).filter(Boolean))].sort().map(value => { const option = ui.h('option') as HTMLOptionElement; option.value = value!; return option; }));
    renderTagBar(hits, unexcluded);
    renderActive(state, exclusions.length ? arrangeHits(unexcluded, { ...arrange, page: 0, pageSize: 1 }).matched - result.matched : 0);
    const focused = doc.activeElement instanceof win.HTMLElement && marketGrid.contains(doc.activeElement) ? doc.activeElement : null;
    const focusName = focused?.closest<HTMLElement>('.extension-market-card')?.dataset.name;
    const focusAction = focused?.classList.contains('extension-get');
    // Cards skip rendering until scrolled to, sized by a placeholder meanwhile. A re-render builds new
    // cards, so each takes over the height its predecessor had: the list keeps its layout, above the
    // window too, instead of every card falling back to the placeholder's height.
    for (const card of marketGrid.querySelectorAll<HTMLElement>(':scope > .extension-market-card[data-name]')) knownHeights.set(card.dataset.name!, contentHeight(card));
    marketGrid.replaceChildren(...result.shown.map(hit => {
      const card = ui.h('article', 'extension-card extension-market-card' + (hit.installed ? ' is-installed' : ''));
      const owner = kind; card.tabIndex = 0; card.setAttribute('role', 'button'); card.setAttribute('aria-label', hitTitle(hit));
      card.addEventListener('click', event => { if (!(event.target as Element).closest('button, a')) openDetail(hit, owner); }, { signal });
      card.addEventListener('keydown', event => { if (event.target === card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openDetail(hit, owner); } }, { signal });
      const heading = ui.h('div', 'extension-card-heading'); const local = installed.find(item => item.name === hit.name);
      const listed = state.hits.some(item => item.name === hit.name);
      const titleBlock = ui.h('div', 'extension-card-titleblock'), titleLine = ui.h('div', 'extension-card-titleline');
      const title = ui.h('span', 'extension-card-title');
      writeMarked(title, hitTitle(hit), terms);
      titleLine.append(title);
      const metaRow = ui.h('div', 'extension-card-metarow');
      // 署名用 author,悬停 npm 账号;没有 author 时写 `npm@账号`。
      // author 在包文档里,回来之前只写版本。发布者是 GitHub Actions 时改用维护者。
      const byline = ui.h('span', 'extension-card-byline'); let bylineHint = '';
      attachHint(byline, () => [byline.scrollWidth > byline.clientWidth ? byline.textContent : '', bylineHint].filter(Boolean).join('\n'));
      const sign = (maintainers: readonly string[] | undefined, author: string | undefined, known: boolean) => {
        const publisher = hit.publisher && hit.publisher !== 'GitHub Actions' ? hit.publisher : undefined;
        const account = hit.maintainers?.[0] ?? publisher ?? maintainers?.[0];
        const name = author ?? (account ? `npm@${account}` : S.authorMissing);
        const version = local?.builtin ? S.builtin : hit.version ? `v${hit.version}` : '';
        byline.textContent = [known ? name : '', version].filter(Boolean).join(GAP);
        bylineHint = author && account ? `npm: @${account}` : '';
        if (bylineHint) byline.setAttribute('aria-description', bylineHint); else byline.removeAttribute('aria-description');
      };
      sign(undefined, hit.author, !!hit.author);
      metaRow.append(byline, ...badgesOf(hit));
      // 搜索结果没带 os 时等包文档
      const placeOs = (os?: readonly string[]) => { metaRow.querySelector('.extension-os')?.remove(); if (os?.length) metaRow.append(osBadge(os)); };
      placeOs(hit.os);
      const elsewhere = remoteOf(hit.name);
      titleLine.append(metaRow); titleBlock.append(titleLine);
      heading.append(packageAvatar(hit.icon ?? (local?.icon ? iconUrl(local.name, local.installedVersion ?? local.version) : undefined)), titleBlock);
      if (listed) void fetchDetail(hit.name, hit.version).then(data => {
        if (signal.aborted) return;
        if (data.displayName && !hit.displayName) writeMarked(title, data.displayName, terms);
        sign(data.maintainers, data.author, true);
        if (!hit.os) placeOs(data.os);
      }).catch(() => { /* Search results remain usable when package metadata is unavailable. */ });
      const description = ui.h('p', 'extension-description'); writeMarked(description, hit.description, terms);
      card.append(heading, description);
      const tags = orderedTags(hit.tags).sort((a, b) => Number(state.tags.includes(b)) - Number(state.tags.includes(a)));
      if (tags.length) {
        const row = ui.h('div', 'extension-tag-row'); row.append(...tags.map(cardTag)); card.append(row);
        card.addEventListener('pointerleave', () => { if (row.classList.contains('is-open')) foldTags(row); }, { signal });
      }
      const foot = ui.h('div', 'extension-card-foot');
      if (hit.rating) foot.append(votes(hit.name, hit.rating), commentCount(hit.name, hit.rating, () => openDetail(hit, owner, true)));
      if (kind !== 'world' && local && (local.state === 'pending-restart' || local.state === 'failed')) foot.append(ui.h('span', '', stateLabels[local.state]));
      if (listed) foot.append(downloadsStat(hit));
      if (hit.date) foot.append(dateStat(hit.date));
      card.append(foot);
      card.dataset.name = hit.name; card.append(elsewhere ? deviceMark(elsewhere) : getButton(hit, owner));
      const known = knownHeights.get(hit.name); if (known) card.style.containIntrinsicHeight = `auto ${known}px`;
      return card;
    }));
    if (focusName) {
      const card = [...marketGrid.querySelectorAll<HTMLElement>('.extension-market-card')].find(card => card.dataset.name === focusName);
      const action = focusAction ? card?.querySelector<HTMLButtonElement>('.extension-get:not(:disabled)') : undefined;
      (action ?? card)?.focus({ preventScroll: true });
    }
    for (const row of marketGrid.querySelectorAll<HTMLElement>('.extension-card .extension-tag-row')) foldTags(row);
    renderInView();
    // A failed search keeps the cards already listed, installed providers among them; its failure shows above them.
    const searchFailed = !!state.messages.market?.bad;
    if (!result.matched && !searchFailed) marketGrid.append(emptyMarket(state));
    // Another page starts at the top of the list at once, however many cards it has.
    pager(marketPager, result.matched, result.page, pageSize(), page => { state.page = page; renderMarket(true); save(); });
    marketPager.hidden = searchFailed && !result.matched;
    paintListProblems(); showProblems();
    shown = { key, page: result.page, size: pageSize() };
    if (leaving) placeAt(back); else if (toTop) scrollRoot.scrollTop = 0;
    reflow?.play();
    return leaving;
  }
  /**
   * The sidebar below the categories. 支持平台 keeps the packages one platform can run (its row counts them; this
   * computer's platform says so on hover); 推荐 picks one of certified and official, with 新品 beside them on its own; 系列
   * select and must all be on a package; 注意事项 only exclude, the plain ones (本地模型 and the like) last. Counts
   * are what the category and installation leave; an excluded row counts what it hides.
   */
  function renderTagBar(hits: readonly SearchHitView[], unexcluded: readonly SearchHitView[]) {
    if (!tagBar) return;
    const state = states[kind], excluded = exclusions;
    const tally = (list: readonly SearchHitView[]) => { const counts = new Map<string, number>(); for (const hit of list) for (const id of hit.tags ?? []) if (marketIndex.tags[id]) counts.set(id, (counts.get(id) ?? 0) + 1); return counts; };
    const counts = tally(hits), present = tally(unexcluded);
    const ids = orderedTags([...present.keys()]);
    const style = (id: string) => marketIndex.tags[id].style;
    const badgeRow = (on: boolean, mark: Parameters<typeof icon>[1], label: string, hint: string, count: number, onClick: () => void, cls = '') => {
      const toggle = ui.h('button', 'extension-tag is-badge extension-badge-toggle' + cls + (on ? ' is-active' : '')) as HTMLButtonElement; toggle.type = 'button';
      toggle.append(icon(doc, mark), sidebarName(toggle, label, hint), ui.h('span', 'extension-tag-count', String(count)));
      toggle.setAttribute('aria-pressed', String(on));
      toggle.addEventListener('click', () => { onClick(); state.page = 0; renderMarket(); save(); }, { signal });
      return toggle;
    };
    const pick = (key: 'certifiedOnly' | 'officialOnly') => () => { const on = !state[key]; state.certifiedOnly = state.officialOnly = false; state[key] = on; };
    const certifiedCount = hits.filter(h => h.certified).length, officialCount = hits.filter(h => h.official).length, newCount = hits.filter(h => h.isNew).length;
    const recommended = [
      ...certifiedCount || state.certifiedOnly ? [badgeRow(state.certifiedOnly, 'shield-check', S.certified, S.certifiedHint, certifiedCount, pick('certifiedOnly'))] : [],
      ...officialCount || state.officialOnly ? [badgeRow(state.officialOnly, 'cortico', S.officialRelease, S.officialHint, officialCount, pick('officialOnly'))] : [],
      ...newCount || state.newOnly ? [badgeRow(state.newOnly, 'sparkles', S.newLabel, S.newHint(marketIndex.newDays ?? 14), newCount, () => { state.newOnly = !state.newOnly; }, ' is-new')] : [],
    ];
    const platforms = Object.keys(PLATFORM_ICONS).map(id => badgeRow(state.platform === id, PLATFORM_ICONS[id]!, platformName(id), id === platform ? S.thisPlatform : '',
      hits.filter(hit => osAllowed(hit.os, id)).length, () => { state.platform = state.platform === id ? '' : id; }, ' is-platform'));
    // Platforms are plain rows, grey until picked, not in the badges' colour.
    for (const row of platforms) row.classList.remove('is-badge');
    const select = (id: string) => tagChip(id, { active: state.tags.includes(id), count: counts.get(id) ?? 0, onToggle: () => toggleTag(id), helpMark: true });
    // 注意事项: the row itself excludes; the eye at its end shows it.
    const exclude = (id: string) => {
      const off = excluded.includes(id), row = tagChip(id, { count: present.get(id) ?? 0, onToggle: () => toggleExclude(id), helpMark: true });
      row.classList.add('is-exclusion'); row.classList.toggle('is-excluded', off); row.setAttribute('aria-pressed', String(off));
      row.setAttribute('aria-label', (off ? S.stopExcluding : S.excludeTag)(tagLabel(id) ?? id));
      row.append(icon(doc, off ? 'eye-off' : 'eye', 'icon extension-tag-eye'));
      return row;
    };
    const cautions = orderedTags([...new Set([...present.keys(), ...exclusions])]).filter(isExclusion);
    const groups: Array<[string, HTMLElement[]]> = [
      [S.tagGroups.platforms, hits.length || state.platform ? platforms : []],
      [S.tagGroups.badges, recommended],
      [S.tagGroups.series, ids.filter(id => style(id) === 'official' && (counts.has(id) || state.tags.includes(id))).map(select)],
      [S.tagGroups.cautions, [...cautions.filter(id => style(id)), ...cautions.filter(id => !style(id))].map(exclude)],
    ];
    const rows = groups.filter(([, items]) => items.length).flatMap(([label, items]) => {
      const row = ui.h('div', 'extension-tag-row'); row.append(...items);
      return [ui.h('span', 'extension-tagbar-label', label), row];
    });
    // Emptied, it keeps its rows until it has folded; first filled, it folds open to them; between, it goes from height to height.
    const bar = tagBar;
    if (rows.length && !bar.hidden && bar.childElementCount) resize(bar, () => bar.replaceChildren(...rows));
    else if (rows.length) bar.replaceChildren(...rows);
    warningControl?.classList.toggle('is-open', warningsHidden()); warningControl?.setAttribute('aria-pressed', String(warningsHidden()));
    foldTo(tagBar, !!rows.length);
    // A row redrawn under the pointer (the one just clicked) gets no pointerenter until the pointer moves.
    const under = tagPointer && doc.elementFromPoint(tagPointer.x, tagPointer.y)?.closest('.extension-tag');
    if (under && tagBar.contains(under)) hints.get(under)?.show();
  }
  /**
   * Above the cards: the first line names what is selected, the second what is excluded and how many packages
   * that hides here. Each item removes itself.
   */
  function renderActive(state: CategoryState, hidden: number) {
    if (!activeBar) return;
    const item = (label: string, onRemove: () => void, cls = '') => {
      const button = ui.h('button', 'extension-active-item' + cls) as HTMLButtonElement; button.type = 'button';
      button.append(ui.h('span', '', label), icon(doc, 'close')); button.setAttribute('aria-label', S.removeFilter(label));
      button.addEventListener('click', onRemove, { signal });
      return button;
    };
    // The installation switch and the advanced fields are drawn with the panel, so removing them redraws it.
    const drop = (change: () => void) => () => { change(); state.page = 0; save(); render(); };
    const chosen = [
      ...state.catalogCategory !== 'all' ? [item(categoryName(state.catalogCategory), drop(() => { state.catalogCategory = 'all'; }))] : [],
      ...state.installation !== 'all' ? [item(state.installation === 'installed' ? S.alreadyInstalled : S.notInstalled, drop(() => { state.installation = 'all'; }))] : [],
      ...state.certifiedOnly ? [item(S.certified, drop(() => { state.certifiedOnly = false; }))] : [],
      ...state.officialOnly ? [item(S.officialRelease, drop(() => { state.officialOnly = false; }))] : [],
      ...state.newOnly ? [item(S.newLabel, drop(() => { state.newOnly = false; }))] : [],
      ...state.platform ? [item(platformName(state.platform), drop(() => { state.platform = ''; }))] : [],
      ...state.tags.map(id => item(tagLabel(id) ?? id, drop(() => { state.tags = state.tags.filter(t => t !== id); }))),
      ...state.author.trim() ? [item(labelled(S.advancedAuthor, state.author.trim()), drop(() => { state.author = ''; }))] : [],
      ...state.keyword.trim() ? [item(labelled(S.advancedKeyword, state.keyword.trim()), drop(() => { state.keyword = ''; }))] : [],
      ...state.license.trim() ? [item(labelled(S.advancedLicense, state.license.trim()), drop(() => { state.license = ''; }))] : [],
      ...state.sinceDays ? [item(S.sinceLabel(state.sinceDays), drop(() => { state.sinceDays = 0; }))] : [],
      ...state.minDownloads ? [item(`${S.advancedDownloads} ${ui.fmt.count(state.minDownloads)}`, drop(() => { state.minDownloads = 0; }))] : [],
    ];
    const excluded = exclusions.filter(id => marketIndex.tags[id]).map(id => {
      const el = item(tagLabel(id)!, () => toggleExclude(id), ' is-excluded'); const tone = marketIndex.tags[id].style; if (tone) el.classList.add('is-' + tone);
      return el;
    });
    const line = (label: string, items: HTMLElement[], note?: string) => {
      // Items that wrap line up under the first item, not under the label.
      const row = ui.h('div', 'extension-active-row'), list = ui.h('div', 'extension-active-items'); list.append(...items);
      if (note) list.append(ui.h('span', 'extension-active-note', note));
      row.append(ui.h('span', 'extension-active-label', label), list);
      return row;
    };
    // closing, it keeps its rows until it has folded
    if (chosen.length || excluded.length) activeBar.replaceChildren(
      ...chosen.length ? [line(S.activeChosen, chosen)] : [],
      ...excluded.length ? [line(S.activeExcluded, excluded, hidden ? S.hiddenByExclusions(hidden) : undefined)] : [],
    );
    foldTo(activeBar, !!(chosen.length || excluded.length));
  }
  function load(): Promise<boolean> { return refreshed(loadList()); }
  async function loadList(): Promise<boolean> {
    if (signal.aborted) return false;
    const generation = ++loadGeneration;
    try {
      const data = await get<{ dir: string; platform?: string; extensions: ExtensionView[] }>('/api/extensions', { signal });
      if (signal.aborted || generation !== loadGeneration) return !signal.aborted;
      installed = data.extensions; directory = data.dir; platform = data.platform ?? ''; listFeedback('');
      renderRestart(); renderMarket(); workspace?.onChange(installed.filter(item => item.kind === kind || !item.kind)); return true;
    } catch (error) { if (!signal.aborted && generation === loadGeneration) listFeedback(S.listLoadFailed(errText(error))); return false; }
  }
  async function checkUpdates() {
    if (signal.aborted) return;
    const generation = ++updateGeneration;
    try { const data = await get<UpdateResultView>('/api/extensions/updates', { signal }); if (signal.aborted || generation !== updateGeneration) return; const { errors } = data; updates = new Map(data.updates.map(u => [u.name, u])); announceUpdates(); renderRestart(); renderMarket(); message(kind, 'updates', errors.length ? S.updateCheckFailed(errors.map(e => `${e.name}: ${e.error}`).join('; ')) : '', true); }
    catch (error) { if (!signal.aborted && generation === updateGeneration) message(kind, 'updates', S.updateCheckFailed(errText(error)), true); }
  }
  function search(owner: Category) { return refreshed(searchMarket(owner)); }
  async function searchMarket(owner: Category) {
    const state = states[owner], generation = ++state.generation;
    try {
      const data = await get<{ hits: SearchHitView[]; partial?: boolean; registry?: string; index?: MarketIndexView }>(`/api/extensions/search?kind=${owner}`, { signal });
      if (signal.aborted || state.generation !== generation) return;
      message(owner, 'market', '');
      registry = data.registry ?? ''; marketIndex = data.index ?? { tags: {} }; state.hits = data.hits; state.fetched = true;
      // 记着的类别索引里没有了时回到全部
      if (!catalogCategoryIds(marketIndex.categories).includes(state.catalogCategory)) state.catalogCategory = 'all';
      message(owner, 'index', [data.partial ? S.partial : '', data.index?.stale ? S.indexStale(data.index.stale) : ''].filter(Boolean).join('\n'), true); if (owner === kind) { renderRestart(); renderMarket(); }
    } catch (error) { if (!signal.aborted && state.generation === generation) { state.fetched = true; message(owner, 'market', S.searchFailed(errText(error)), true); if (owner === kind) renderMarket(); } }
  }
  async function loadRegistry() {
    try { registrySetting = await get<RegistryView>('/api/extensions/registry', { signal }); }
    catch (error) { if (!signal.aborted) message(kind, 'registry', errText(error), true); return; }
    if (signal.aborted) return;
    // An unusable configured source opens the npm source panel, where its error stays.
    if (registrySetting.registryError) {
      message(kind, 'registry', registrySetting.registryError, true);
      if (!registryOpen) {
        registryOpen = true; panel.querySelector<HTMLElement>('.extension-registry')?.removeAttribute('hidden');
        const toggle = panel.querySelector('.extension-registry-toggle'); toggle?.classList.add('is-open'); toggle?.setAttribute('aria-expanded', 'true');
      }
    } else if (states[kind].messages.registry?.bad) message(kind, 'registry', S.registryHelp);
    if (registryInput) { registryInput.placeholder = registrySetting.registry ?? ''; if (registryDraft === null) registryInput.value = registrySetting.configured ?? ''; }
  }
  let catalogRead = false;
  function readCatalog() { if (catalogRead) return; catalogRead = true; void checkUpdates(); void search(kind); void loadRegistry(); }
  /** 换源后已取到的搜索结果、包详情与更新检查都作废,按新源重取。 */
  async function saveRegistry(value: string, anchor: Element) {
    const owner = kind;
    try { registrySetting = await post<RegistryView>('/api/extensions/registry', { registry: value }, { signal }); }
    catch (error) { if (!signal.aborted) problems.show(anchor, errText(error)); return; }
    if (signal.aborted) return;
    registryDraft = null; detailsCache.clear(); failedDetails.clear(); updates = new Map(); announceUpdates();
    for (const state of Object.values(states)) {
      state.hits = []; state.fetched = false; state.generation++; delete state.messages.market;
    }
    render();
    message(owner, 'registry', S.registryHelp);
    const button: Anchor = () => panel.querySelector('.extension-registry .btn');
    if (registrySetting.registryError) controlProblem('registry', button, registrySetting.registryError);
    void checkUpdates(); void search(owner);
  }
  /** The listed package already shows a warning tag: adding it will open the risk warning (`confirmRisk`). */
  function listedRisk(name: string, owner: Category) {
    const hit = states[owner].hits.find(entry => entry.name === name);
    return !!hit?.tags?.some(id => marketIndex.tags[id]?.style === 'warning');
  }
  const isInstalled = (name: string) => installed.some(item => item.name === name && item.state !== 'removed');
  /**
   * Before adding a package with warning tags, wherever the add starts (a card, a page, an article, a release, a name typed
   * by hand): the default warning dialog lists each tag with what it means and the official note. The tags come from the
   * server's check, which reads the market data even when the list has not loaded. True when there is nothing to ask or
   * the user goes ahead.
   */
  async function confirmRisk(name: string, risk: RiskView | undefined, owner: Category) {
    if (!risk?.warnings.length) return true;
    const world = owner === 'world';
    const body = ui.h('div', 'extension-risk');
    const list = ui.h('ul', 'extension-risk-tags');
    for (const tag of risk.warnings) { const row = ui.h('li'); row.append(ui.h('b', '', tag.label), ui.h('span', '', plainHint(tag.hint))); list.append(row); }
    const hit = states[owner].hits.find(entry => entry.name === name);
    body.append(ui.h('p', 'extension-risk-lead', S.installWarningLead(hit?.displayName ?? name)), list);
    // The official note, in a block of its own under its heading.
    if (risk.note) { const note = ui.h('div', 'extension-risk-note'); note.append(ui.h('b', '', S.installWarningNote), ui.h('p', '', risk.note)); body.append(note); }
    body.append(ui.h('p', 'extension-risk-advice', S.installWarningAdvice(world)));
    // The console's own warning dialog, which takes the list as its body and names the button after the add.
    return await confirmDialog(dialogEnvironment(ui), { title: S.installWarningTitle(world), body, danger: true, ok: S.installWarningOk(world) }) && !signal.aborted;
  }
  /**
   * Installation checks the package kind before writing. The install response says whether the package
   * waits for a restart; a package the process refused to load is reported with its reason.
   * Catalog operations show progress on the action button and errors beside `anchor`.
   */
  async function operate(action: 'install' | 'delete', target: Target, owner: Category, anchor: Anchor, onProgress?: (text: string) => void): Promise<string | undefined> {
    const identity = 'name' in target ? target.name : target.path; if (busy.has(identity)) return;
    const actionLabel = action === 'delete' ? S.deletedAction : isInstalled(identity) ? S.updatedAction : S.installedAction;
    pendingProblems.delete('operation:' + identity); problems.hide();
    let problem: string | undefined, done: string | undefined;
    busy.add(identity); renderRestart(); renderMarket(); onProgress?.(S.progress(actionLabel, identity));
    try {
      let name = identity, version: string | undefined, resultKind: string | undefined, restart = true;
      if (action === 'install') {
        const checked = await post<{ name: string; version: string; kind: string; risk?: RiskView }>('/api/extensions/check', { target, kind: owner }, { signal });
        ({ name, version, kind: resultKind } = checked);
        // Adding (not updating) a package: the risk warning comes between the check and the install.
        if (!isInstalled(checked.name) && !await confirmRisk(checked.name, checked.risk, owner)) return;
        ({ restartRequired: restart } = await post<{ restartRequired: boolean }>('/api/extensions/install', 'path' in target ? target : { name: checked.name, version: checked.version }, { signal }));
      } else {
        // Not aborted with the page: the server finishes the uninstall anyway, and the World layout then drops the package.
        await post('/api/extensions/uninstall', { name: identity });
        workspace?.onRemoved(name);
      }
      if (signal.aborted) return;
      const activateHint = actionLabel === S.installedAction && resultKind === 'world' ? ' ' + S.worldActivateHint : '';
      done = `${S.completed(actionLabel, name)}${version ? ' ' + S.version(version) : ''}${restart ? ' ' + S.restartNeeded : ''}${activateHint}`;
      updateGeneration++; if (updates.delete(name)) announceUpdates();
      if (action === 'install' && actionLabel === S.installedAction) workspace?.onAdded(name);
      if (!await load()) listFeedback(S.completed(actionLabel, name) + ' ' + listErrorText);
      else if (action === 'install') {
        const refused = installed.find(item => item.name === name && item.state === 'failed');
        if (refused) problem = refused.reason || S.stateFailed;
      }
    } catch (error) { if (!signal.aborted) problem = errText(error); }
    finally { busy.delete(identity); if (!signal.aborted) { onProgress?.(''); renderRestart(); renderMarket(); } }
    if (problem === undefined || signal.aborted) return done;
    controlProblem('operation:' + identity, () => {
      const control = anchor();
      return problemAnchorVisible(control) ? control : marketControl(identity);
    }, problem);
  }
  async function remove(name: string, anchor: Anchor, opts: { ask?: boolean } = {}) {
    if (busy.has(name) || (opts.ask !== false && !await ui.confirm({ title: S.remove, body: S.removeBody, danger: true })) || signal.aborted) return;
    await operate('delete', { name }, kind, anchor);
  }
  /** When each detail box began to wait for its package; its first paint after a wait fades in (see renderDetail). */
  const loadingSince = new WeakMap<HTMLElement, number>();
  /** The detail page's install control, repainted whenever the market's cards are. */
  const detailControls = new Map<HTMLElement, () => void>();
  /**
   * A package's information, everything in one column: the header, one scrolling row of tags, the links, a row of facts,
   * the pictures, the description (folded when long), the comments, then the technical details behind a switch.
   */
  function renderDetail(box: HTMLElement, data: PackageDetailView, owner: Category, hit?: SearchHitView, item?: ExtensionView) {
      const historyOpen = box.querySelector<HTMLDetailsElement>('details.extension-releases')?.open ?? false;
      const listed = hit ?? states[owner].hits.find(entry => entry.name === data.name);
      const tags = orderedTags(listed?.tags);
      const local = item ?? installed.find(entry => entry.name === data.name && entry.state !== 'removed');
      const elsewhere = item ? undefined : remoteOf(data.name);
      const avatarSrc = listed?.icon ?? (local?.icon ? iconUrl(local.name, local.installedVersion ?? local.version) : undefined);
      const header = ui.h('div', 'extension-detail-header');
      header.append(packageAvatar(avatarSrc));
      const heading = ui.h('div', 'extension-detail-heading');
      heading.append(ui.h('div', 'extension-detail-name', data.displayName ?? listed?.displayName ?? local?.metadata?.displayName ?? local?.label ?? data.name));
      heading.append(ui.h('div', 'extension-detail-sub', item?.builtin ? S.builtin : `${data.name}@${elsewhere?.package.version ?? local?.installedVersion ?? data.version}`));
      // On the page the badges go to the row of facts.
      const badgeList = listed ? badgesOf(listed) : [];
      header.append(heading);
      // The control centres on the header; what goes under it (problems, removal, the version history)
      // hangs below it, outside the centring.
      const cta = ui.h('div', 'extension-detail-cta'), below = ui.h('div', 'extension-detail-cta-below');
      // The market card's control, repainted with the cards: install, its progress, an update, installed;
      // an installed bot or provider's delete sits to its right, the two centred together. A built-in
      // one comes with the framework: it is only installed.
      if (elsewhere) {
        const control = ui.h('div', 'extension-detail-control');
        control.append(deviceMark(elsewhere)); cta.append(control);
      }
      else if (!item?.builtin) {
        const isInstalled = () => installed.some(entry => entry.name === data.name && entry.state !== 'removed');
        const os = listed?.os ?? data.os, base = listed ?? { description: data.description ?? '', downloads: { month: 0 }, dependents: 0, links: {} };
        const blocked = !data.manifest || !!data.problems?.length || data.manifest.kind !== owner;
        const control = ui.h('div', 'extension-detail-control'), anchor: Anchor = () => control.querySelector('.extension-get');
        const eraseControl = () => {
          const current = local && installed.find(entry => entry.name === local.name && entry.state !== 'removed');
          if (owner === 'world' || !current || current.builtin) return [];
          const erase = ui.h('button', 'extension-get extension-erase') as HTMLButtonElement; erase.type = 'button';
          erase.setAttribute('aria-label', S.remove); attachHint(erase, S.remove); erase.append(icon(doc, 'trash'));
          erase.disabled = busy.has(current.name);
          erase.addEventListener('click', () => void (async () => {
            erase.disabled = true;
            try {
              await remove(current.name, () => erase);
              if (!installed.some(entry => entry.name === current.name && entry.state !== 'removed') && detail?.box === box) detail.handle.dispose();
            } finally { erase.disabled = busy.has(current.name); }
          })(), { signal });
          return [erase];
        };
        const paint = () => control.replaceChildren(installControl({ ...base, name: data.name, version: data.version, os, installed: isInstalled() }, owner, { anchor, blocked }), ...eraseControl());
        paint(); detailControls.set(control, paint); cta.append(control);
        if (!isInstalled()) {
          for (const text of data.problems ?? []) below.append(ui.h('p', 'extension-cta-problem', text));
          if (!osSupported(os)) below.append(ui.h('p', 'extension-cta-problem', S.osUnsupported(platformName(platform))));
        }
      }
      if (owner === 'bot' && local && local.state !== 'removed') below.append(ui.h('p', 'extension-create-help', S.createBody), ui.h('pre', '', 'pnpm start --new'));
      if (listed?.supersededBy) {
        const next = listed.supersededBy, target = states[owner].hits.find(entry => entry.name === next);
        const [before, after] = S.supersededBy.split('{}');
        const link = ui.h('a', 'extension-superseded-link', target?.displayName ?? next); link.href = '#';
        link.addEventListener('click', event => { event.preventDefault(); openDetail(target ?? { name: next, version: '', description: '', downloads: {}, dependents: 0, links: {}, installed: false }, owner); }, { signal });
        const line = ui.h('p', 'extension-cta-superseded'); line.append(before, link, after); below.append(line);
      }
      cta.append(below); header.append(cta);
      const links = ui.rowbar(); links.classList.add('extension-detail-actions');
      for (const [name, href] of Object.entries(data.links)) if (href && /^https?:\/\//i.test(href)) {
        const label = S.linkNames[name as keyof typeof S.linkNames];
        const a = ui.h('a', 'btn secondary sm extension-detail-link'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
        a.append(icon(doc, LINK_ICONS[name as keyof typeof LINK_ICONS] ?? 'download'), ui.h('span', '', label)); links.append(a);
      }
      const changelogUrl = data.changelogUrl;
      if (changelogUrl && /^https?:\/\//i.test(changelogUrl)) {
        const a = ui.h('a', 'btn secondary sm extension-detail-link'); a.href = changelogUrl; a.target = '_blank'; a.rel = 'noopener noreferrer';
        a.append(icon(doc, 'text'), ui.h('span', '', S.changelogLink)); links.append(a);
      }
      const comments = box.querySelector<HTMLElement>('.extension-detail-side');
      const activeComment = comments?.contains(doc.activeElement) ? doc.activeElement as HTMLElement : null;
      // A repaint keeps where the page was.
      const pageScroller = box.closest<HTMLElement>('.page-sheet');
      const scrolled = pageScroller?.scrollTop ?? 0;
      const introOpen = box.querySelector('.extension-page-fold')?.classList.contains('is-open') ?? false;
      // The technical panels: the details, then the package's tools and events and its prompts when it declares them.
      const info = ui.h('div', 'extension-detail-panel');
      const pages: Array<{ value: string; label: string; el: HTMLElement }> = [{ value: 'info', label: S.detailInfoTab, el: info }];
      const described = describeSection(data.describe);
      if (described) { const panel = ui.h('div', 'extension-detail-panel'); panel.append(described.el); pages.push({ value: 'describe', label: described.title, el: panel }); }
      const prompts = promptsSection(data.describe);
      if (prompts) { const panel = ui.h('div', 'extension-detail-panel'); panel.append(prompts.el); pages.push({ value: 'prompts', label: prompts.title, el: panel }); }
      const switched: HTMLElement[] = [];
      let techTabs: HTMLElement | undefined;
      if (pages.length > 1) {
        const tab = pages.some(page => page.value === box.dataset.tab) ? box.dataset.tab! : 'info';
        // On the page a switch swaps the panels and eases the section from the old panel's height to the new one's: the
        // page below moves once, one way. (Folding one shut while the other opens dips and comes back, which at the bottom
        // of the page shakes it.)
        const show = (value: string, animate = false) => {
          if (animate && value === box.dataset.tab) return;
          box.dataset.tab = value;
          const swap = () => { for (const page of pages) page.el.hidden = page.value !== value; };
          const holder = pages[0]!.el.parentElement;
          if (animate && holder) resize(holder, swap, { duration: cssMs(holder, '--motion-slow', 280), arriving: pages.filter(page => page.value === value).map(page => page.el) });
          else swap();
        };
        const tabs = ui.segmented(pages.map(({ value, label }) => ({ value, label })), { value: tab, onSelect: value => show(value, true) });
        tabs.el.classList.add('extension-detail-tabs');
        techTabs = tabs.el;
        switched.push(tabs.el, ...pages.map(page => page.el)); show(tab);
      } else switched.push(info);
      // Pictures in the description go to the gallery; the text keeps the rest.
      const blurb = takeImages(local?.builtin ? [local.description, S.builtinNote].filter(Boolean).join(' ') : data.description ?? '—');
      const intro = ui.h('div', 'extension-intro');
      intro.append(renderMarkdown(doc, blurb.text || '—'));
      // 内建条目要有对应的 npm 包才在索引里
      const indexed = (!item?.builtin || !!listed) && Object.keys(marketIndex.tags).length > 0;
      // The tag feedback link follows the last tag on its line.
      let tagRow: HTMLElement | undefined;
      if (tags.length || indexed) {
        tagRow = ui.h('div', 'extension-tag-row'); tagRow.append(...tags.map(id => tagChip(id, { bareHint: true })));
        if (indexed) { const report = ui.h('a', 'extension-tag-feedback', S.feedbackTags); report.href = tagIssueUrl(listed?.name ?? data.name); report.target = '_blank'; report.rel = 'noopener noreferrer'; tagRow.append(report); }
      }
      // The listing's screenshots, then those from the text. Only shown when there are any.
      const images = [...(listed?.screenshots ?? []).map(src => ({ src, alt: '' })), ...blurb.images];
      const information = ui.h('section', 'extension-detail-information'); info.append(information);
      if (item?.reason) information.append(ui.msgline(item.reason, true));
      if (item?.webUi === 'missing') information.append(ui.msgline(S.noteWebUiMissing, true));
      for (const text of [...item ? data.problems ?? [] : [], ...data.warnings]) information.append(ui.msgline(text, true));
      if (data.deprecated) information.append(ui.msgline(S.deprecated(data.deprecated), true));
      const rows = [
        { k: S.authorLabel, v: item?.author ?? data.author ?? S.unknownAuthor },
        ...(item ? [{ k: S.fieldInstalledVersion, v: item.installedVersion ?? item.version ?? '—' }, { k: S.directory, v: item.location ?? directory }] : []),
        { k: item?.builtin ? S.runtime : S.fieldVersion, v: data.published ? `${data.version}${GAP}${data.published.slice(0, 10)}` : data.version }, { k: S.fieldLicense, v: data.license ?? '—' },
        { k: S.fieldReleases, v: data.versionCount ? S.releaseCount(data.versionCount, data.created?.slice(0, 10) ?? '') : '—' },
        { k: S.fieldSize, v: data.unpackedSize === undefined ? '—' : S.sizeAndFiles(ui.fmt.bytes(data.unpackedSize), data.fileCount ?? 0) },
        { k: S.fieldMaintainers, v: inList(...data.maintainers) || '—' },
        { k: S.fieldNode, v: data.engines ?? '—' }, { k: S.fieldPlatform, v: (listed?.os ?? data.os)?.length ? osText((listed?.os ?? data.os)!) : S.osAny }, { k: S.fieldDeps, v: data.dependencies.join(S.listSeparator) || S.none },
        { k: S.fieldKeywords, v: inList(...data.keywords ?? []) || '—' },
        { k: S.fieldDownloads, v: hit ? downloadsText(hit) : '—' }, { k: S.fieldDependents, v: hit ? String(hit.dependents) : '—' },
      ];
      information.append(ui.kv(rows));
      // a built-in extension comes with the framework and has no versions to choose
      if (!item?.builtin) {
        const releases = ui.h('details', 'extension-releases'); releases.open = historyOpen;
        releases.append(ui.h('summary', '', S.fieldHistory));
        const history = ui.h('div', 'extension-history');
        const current = local;
        const linked = /^(link:|file:)/.test(current?.spec ?? '');
        for (const release of data.history) {
          const row = ui.h('div');
          const same = (current?.installedVersion ?? current?.version) === release.version;
          const incompatible = !same && !!release.problems?.length;
          const button = ui.button(same ? S.currentVersion : incompatible ? S.incompatible : S.installVersion, { variant: 'danger', size: 'sm', onClick: () => void installRelease(box, data, release.version, owner) });
          button.classList.add('extension-version-action'); button.dataset.version = release.version;
          button.disabled = same || incompatible || linked || busy.has(data.name);
          if (linked) button.title = S.localVersionNote;
          const notes = data.changelog?.[release.version];
          // Left the version over its date; right what can be done with it (or its state: current, incompatible).
          const main = ui.h(notes ? 'summary' : 'div', 'extension-history-main');
          main.append(ui.h('code', '', release.version), ui.h('time', 'extension-history-date', release.date.slice(0, 10) || '—'));
          if (notes) main.append(ui.h('span', 'chev'));
          let left: HTMLElement = main;
          if (notes) {
            const body = ui.h('div', 'extension-history-notes'); body.append(renderMarkdown(doc, notes));
            left = ui.h('details', 'extension-history-fold'); left.append(main, body);
          }
          if (same) button.classList.add('is-current'); else if (incompatible) button.classList.add('is-incompatible');
          row.append(left, ...elsewhere ? [] : [button]);
          if (incompatible) row.append(ui.h('p', 'extension-history-problem', release.problems!.join(' ')));
          history.append(row);
        }
        releases.append(data.history.length ? history : ui.h('p', 'empty-line extension-history-empty', S.noHistory)); below.append(releases);
      }
      const side = indexed ? comments ?? ui.h('aside', 'extension-detail-side') : undefined;
      if (side && !comments) side.append(commentsSection(listed?.name ?? data.name, listed?.rating));
      const hero = ui.h('div', 'extension-page-hero');
      hero.append(header);
      // Under the header: the tags, then the links.
      const parts: HTMLElement[] = [hero];
      if (tagRow) parts.push(scrollStrip(tagRow, 'extension-page-tags').el);
      if (links.hasChildNodes()) parts.push(links);
      const facts = factsRow(data, listed, item, badgeList);
      if (facts) parts.push(facts);
      if (images.length) parts.push(gallery(doc, images, signal));
      const about = ui.h('section', 'extension-page-section extension-page-about');
      const fold = ui.h('div', 'extension-page-fold'); fold.classList.toggle('is-open', introOpen); fold.append(intro);
      const more = ui.h('button', 'extension-page-more') as HTMLButtonElement; more.type = 'button'; more.hidden = true;
      const paintMore = () => { const open = fold.classList.contains('is-open'); more.textContent = open ? S.commentCollapse : S.commentExpand; more.setAttribute('aria-expanded', String(open)); };
      more.addEventListener('click', () => { resize(intro, () => fold.classList.toggle('is-open'), { duration: cssMs(intro, '--motion-slow', 280) }); paintMore(); }, { signal });
      paintMore();
      about.append(ui.h('h3', 'extension-page-heading', S.introduction), fold, more);
      parts.push(about);
      // Long descriptions fold at a fixed height; the switch only shows when there is more.
      win.requestAnimationFrame(() => { if (!intro.isConnected) return; const long = intro.scrollHeight > intro.clientHeight + 4 || fold.classList.contains('is-open'); more.hidden = !long; fold.classList.toggle('is-long', long); });
      if (side) { side.classList.add('extension-page-section'); parts.push(side); }
      const technical = ui.h('section', 'extension-page-section extension-page-technical');
      // The switch sits right of the heading.
      const technicalHead = ui.h('div', 'extension-page-heading-row');
      technicalHead.append(ui.h('h3', 'extension-page-heading', S.technicalInfo), ...techTabs ? [techTabs] : []);
      technical.append(technicalHead, ...switched.filter(node => node !== techTabs));
      parts.push(technical);
      // The first paint after a wait the reader saw (past the page's own entrance) rises into place where the loading line
      // was, instead of appearing at once.
      const since = loadingSince.get(box); loadingSince.delete(box);
      box.replaceChildren(...parts);
      if (since !== undefined && win.performance.now() - since > 150) for (const part of parts) rise(win, part, 12, 280);
      activeComment?.focus({ preventScroll: true });
      if (pageScroller) pageScroller.scrollTop = scrolled;
  }
  /**
   * The page's row of facts, as app stores have under the header: author, size, platforms, category and badges, each a
   * small label over its value. A fact the package does not give is left out; with none, there is no row.
   */
  function factsRow(data: PackageDetailView, listed: SearchHitView | undefined, item: ExtensionView | undefined, badgeList: HTMLElement[]) {
    // Every fact is its value, then a line of small type; a long author name may take two lines.
    const facts: Array<{ label: string; value: string | Node; sub?: string; title?: string; line?: boolean }> = [];
    // The first author large; under it the second, the second and third, or the second and how many more. Pointing at
    // it lists everyone with their roles. Without an author field, the npm account that published the package.
    const people = authorNames(item?.author ?? data.author ?? listed?.author ?? '');
    const [first, ...rest] = people.length ? people : data.publisher ? [{ name: data.publisher }] : [];
    if (first) {
      const sub = rest.length > 2 ? S.authorsMore(rest[0]!.name, rest.length - 1) : inList(...rest.map(person => person.name));
      const everyone = inList(...people.map(person => person.role ? labelled(person.role, person.name) : person.name));
      facts.push({ label: S.authorLabel, value: first.name, line: true, ...sub ? { sub } : {}, title: everyone || first.name });
    }
    // 下载量：大字是市场统计窗口(index.window)里的下载，小字是累计；从没读到市场数据时是 npm 的近 30 天
    if (listed) {
      const window = marketIndex.window, days = window ? Math.round((Date.parse(window.to) - Date.parse(window.from)) / 86_400_000) + 1 : 30;
      const recent = window ? listed.downloads.recent : listed.downloads.month;
      if (recent !== undefined) facts.push({ label: S.recentDownloads(days), value: ui.fmt.count(recent), ...listed.downloads.total !== undefined ? { sub: S.totalDownloads(ui.fmt.count(listed.downloads.total)) } : {} });
    }
    if (data.unpackedSize !== undefined) facts.push({ label: S.fieldSize, value: ui.fmt.bytes(data.unpackedSize), ...data.fileCount ? { sub: S.fileCount(data.fileCount) } : {} });
    const os = listed?.os ?? data.os;
    if (os?.length) {
      // A mark for each platform it runs on, named on hover; an os list naming something else stays text.
      const platforms = osPlatforms(os);
      if (platforms?.length) {
        const value = ui.h('span', 'extension-fact-platforms');
        for (const platform of platforms) { const mark = ui.h('span', 'extension-fact-platform'); mark.dataset.platform = platform; mark.setAttribute('role', 'img'); mark.setAttribute('aria-label', platformName(platform)); mark.append(icon(doc, PLATFORM_ICONS[platform])); value.append(mark); }
        facts.push({ label: S.fieldPlatform, value, title: osText(os) });
      } else facts.push({ label: S.fieldPlatform, value: osText(os) });
    }
    // Only an indexed package has tags to pick its category by. Like the other facts, two lines at most: the first
    // in the catalog's order (the specific ones before 电脑与应用 and 诊断), then the rest in small type. A package in
    // none of the categories (其他) shows no category.
    const kinds = listed?.tags ? (marketIndex.categories ?? []).filter(entry => inCategory(listed.tags, entry.id)) : [];
    if (kinds.length) {
      const [first, ...rest] = kinds;
      const value = ui.h('span', 'extension-fact-kind'); value.dataset.category = first.id;
      value.append(icon(doc, categoryIcon(first.id)), ui.h('span', '', first.label));
      facts.push({ label: S.detailCategory, value, ...rest.length ? { sub: inList(...rest.map(entry => entry.label)), title: inList(...kinds.map(entry => entry.label)) } : {} });
    }
    if (badgeList.length) { const value = ui.h('span', 'extension-fact-badges'); value.append(...badgeList); facts.push({ label: S.detailBadges, value }); }
    if (!facts.length) return undefined;
    const row = ui.h('dl', 'extension-page-facts');
    for (const fact of facts) {
      const cell = ui.h('div', 'extension-fact');
      const value = ui.h('dd', fact.line ? 'extension-fact-value is-line' : 'extension-fact-value'); value.append(fact.value);
      cell.append(ui.h('dt', 'extension-fact-label', fact.label), value, ...fact.sub ? [ui.h('dd', 'extension-fact-sub', fact.sub)] : []);
      if (fact.title) cell.title = fact.title;
      row.append(cell);
    }
    return row;
  }
  /**
   * A row that keeps to one line and scrolls sideways, with an arrow at each end while there is more that
   * way and the ends fading (`can-prev`, `can-next`): a package page's tags and the catalog's categories.
   */
  function scrollStrip(list: HTMLElement, cls: string) {
    const bar = ui.h('div', `extension-strip ${cls}`);
    list.classList.add('extension-strip-list'); bar.append(list);
    const { paint } = edgeArrows(list, bar, signal, STRIP_FADE);
    return { el: bar, paint: () => win.requestAnimationFrame(paint) };
  }
  function detailLoadError(box: HTMLElement, text: string, retry: () => Promise<unknown>, unavailable = false) {
    const info = box.querySelector('.extension-detail-information')!;
    const note = listProblem(doc, text, retry);
    info.querySelector(':scope > .list-problem')?.remove();
    if (unavailable) {
      info.replaceChildren(note);
      box.querySelector('.extension-releases')?.remove();
    } else info.prepend(note);
  }
  /** 历史版本复用安装流程，保留评论草稿和展开的版本记录。 */
  async function installRelease(box: HTMLElement, data: PackageDetailView, version: string, owner: Category) {
    const current = installed.find(entry => entry.name === data.name && entry.state !== 'removed');
    // Adding a package with risk tags this way asks once, with the risk warning (operate), rather than twice.
    const asksRisk = !current && listedRisk(data.name, owner);
    if (busy.has(data.name) || (!asksRisk && !await ui.confirm({ title: S.versionConfirmTitle, body: S.versionConfirmBody(data.name, current?.installedVersion ?? current?.version ?? null, version), danger: true }))) return;
    if (signal.aborted || busy.has(data.name)) return;
    const pressed: Anchor = () => box.querySelector(`.extension-version-action[data-version="${CSS.escape(version)}"]`);
    const done = operate('install', { name: data.name, version }, owner, pressed);
    box.querySelectorAll<HTMLButtonElement>('.extension-version-action').forEach(button => { button.disabled = true; });
    const result = await done;
    await checkUpdates();
    if (signal.aborted || !box.isConnected) return;
    const latest = installed.find(entry => entry.name === data.name && entry.state !== 'removed');
    for (const button of box.querySelectorAll<HTMLButtonElement>('.extension-version-action')) {
      const release = data.history.find(entry => entry.version === button.dataset.version)!;
      button.disabled = (latest?.installedVersion ?? latest?.version) === release.version || !!release.problems?.length || /^(link:|file:)/.test(latest?.spec ?? '');
    }
    if (result) {
      const installedVersion = latest?.installedVersion ?? latest?.version;
      for (const button of box.querySelectorAll<HTMLButtonElement>('.extension-version-action')) {
        const release = data.history.find(entry => entry.version === button.dataset.version)!;
        button.classList.toggle('is-current', installedVersion === release.version);
        button.textContent = installedVersion === release.version ? S.currentVersion : release.problems?.length ? S.incompatible : S.installVersion;
      }
      const row = [...box.querySelectorAll('tr')].find(row => row.firstElementChild?.textContent === S.fieldInstalledVersion);
      if (row?.lastElementChild) row.lastElementChild.textContent = installedVersion ?? '—';
      problems.show(() => { const button = pressed(); return problemAnchorVisible(button) ? button : box.querySelector('.extension-detail-control .extension-get'); }, result, 'ok');
    }
  }
  /** `toComments`:打开后滚到评论区(从卡片上的评论数点进来)。 */
  function openDetail(hit: SearchHitView, owner: Category, toComments = false) {
    const item = installed.find(item => item.name === hit.name && item.state !== 'removed');
    if (kind !== 'world' && item && !toComments) { showLocal(item); return; }
    showPackage(openPage(), hit, owner, toComments);
  }
  function showPackage(box: HTMLElement, hit: SearchHitView, owner: Category, toComments = false) {
    const item = installed.find(item => item.name === hit.name && item.state !== 'removed');
    const fill = (): Promise<void> => fetchDetail(hit.name, hit.version || undefined, true).then(data => {
      if (!signal.aborted && box.isConnected) { renderDetail(box, data, owner, hit); if (toComments) box.querySelector('.extension-comments')?.scrollIntoView({ block: 'start' }); }
    }).catch(error => {
      if (signal.aborted || !box.isConnected) return;
      renderDetail(box, { name: hit.name, displayName: hit.displayName, version: hit.version, description: hit.description, links: hit.links, versionCount: 0, history: [], warnings: [], frameworkApi: 0, dependencies: [], maintainers: [], installed: !!item }, owner, hit);
      // The package of a World on another device need not be published: what the device says of it is shown instead.
      if (!remoteOf(hit.name)) detailLoadError(box, errText(error), fill, true);
    });
    void fill();
  }

  /**
   * 重启 = 落标志 + 规范关机,之后轮询 lifecycle 等同一部署的新进程就绪再刷新页面。
   * 未完成的关机步骤列在对话框里。
   */
  async function restart() {
    if (!canRestart) return;
    pendingProblems.delete('restart'); problems.hide();
    if (!await ui.confirm({ title: supervised ? S.restartConfirmTitle : S.restartNoLoopTitle, body: supervised ? S.restartConfirmBody : S.restartNoLoopBody, danger: !supervised })) return;
    try {
      const before = await get<Life>('/api/run/lifecycle', { signal });
      save(); win.sessionStorage.setItem(storageKey + ':restart', JSON.stringify(before));
      showRestarting(true);
      let report: PowerReport | undefined;
      try { report = await post<PowerReport>('/api/run/restart', undefined, { signal }); } catch (error) {
        if ((error as { status?: number }).status) { win.sessionStorage.removeItem(storageKey + ':restart'); throw error; }
      }
      if (report?.error) { win.sessionStorage.removeItem(storageKey + ':restart'); throw new Error(report.error); }
      const incomplete = (report?.steps ?? []).filter(step => !step.ok);
      if (report && incomplete.length) {
        void notice(ui, {
          title: supervised ? S.doneRestartSupervised : S.doneRestart,
          body: stepReport(doc, report.result ?? S.resultDefault, incomplete.map(step => ({ ok: false, text: labelled(step.label, step.detail ?? S.stepIncomplete) }))),
        });
      }
      watchRestart(before);
    } catch (error) { if (!signal.aborted) { win.sessionStorage.removeItem(storageKey + ':restart'); showRestarting(false); controlProblem('restart', restartControl, errText(error)); } }
  }
  /** What the page waits for while the process restarts; empty otherwise. */
  let restartNote = '';
  const paintRestartNote = () => { const node = workspace?.restartStatus ?? messageNodes.restart; if (node) node.textContent = restartNote; };
  /** Disables the restart control and says what the page waits for while the process is restarting. */
  function showRestarting(on: boolean) {
    restartRoot.classList.toggle('is-restarting', on);
    restartNote = on ? supervised ? S.reloadWait : S.restartManual : '';
    paintRestartNote(); renderRestart();
  }
  function watchRestart(before: Life) {
    const check = async () => {
      if (signal.aborted) return;
      try {
        const next = await get<Life>('/api/run/lifecycle', { signal });
        if (restartOutcome(before, next) === 'wrong-deployment') { win.sessionStorage.removeItem(storageKey + ':restart'); showRestarting(false); controlProblem('restart', restartControl, S.otherBot); return; }
        if (restartOutcome(before, next) === 'ready') { win.sessionStorage.removeItem(storageKey + ':restart'); save(); workspace?.beforeReload(); win.location.reload(); return; }
      } catch { /* Wait while the listener is unavailable. */ }
      lifecycle.timeout(() => void check(), 1000);
    }; void check();
  }
  /** The extension catalog's manual install fold, kept open across re-renders. */
  let manualOpen = false;
  function render() {
    const state = states[kind];
    const keptScroll = scrollRoot.scrollTop;
    // The cards are about to go: where they were is noted for their combination first.
    if (marketGrid?.isConnected) rememberPlace();
    // The panel is rebuilt with a new grid; its cards still move from where the old ones were.
    const reflow = measureCards();
    manualOpen = panel.querySelector<HTMLDetailsElement>('.world-manual')?.open ?? manualOpen;
    panel.replaceChildren(); messageNodes = {};
    const restartButton = canRestart ? ui.button(S.restartProcess, { onClick: () => void restart() }) : undefined;
    restartButton?.classList.add('extension-restart');
    messageNodes.list = ui.msgline(); messageNodes.list.classList.add('extension-list-feedback'); messageNodes.list.setAttribute('role', 'status');
    // Page state: the restart's wait beside the restart control (a World page has its own place for it).
    if (!workspace) { messageNodes.restart = ui.msgline(); messageNodes.restart.classList.add('inline-status'); messageNodes.restart.setAttribute('role', 'status'); }
    const filters = ui.rowbar(); filters.classList.add('extension-toolbar');
    const clear = clearButton = ui.button('', { onClick: () => clearFilters() }); clear.classList.add('extension-clear'); clear.append(icon(doc, 'close'), ui.h('span', '', S.clearFilters));
    filters.append(ui.input({ type: 'search', value: state.filter, placeholder: S.filterPlaceholder, onInput: value => { state.filter = value; state.page = 0; renderMarket(); save(); } }), ui.select({ value: state.sort, options: HIT_SORTS.filter(value => kind === 'world' || !TREND_SORTS.includes(value)).map(value => ({ value, label: S.sortLabel[value] })), onChange: value => { state.sort = value as HitSort; state.page = 0; renderMarket(); save(); } }), sizePicker(), clear, ui.button(S.refresh, { onClick: () => { void replayCards(Promise.all([load(), search(kind)])); void checkUpdates(); } }));
    const advancedToggle = ui.h('button', 'extension-advanced-toggle' + (state.advanced ? ' is-open' : ''), S.advancedSearch) as HTMLButtonElement; advancedToggle.type = 'button';
    advancedToggle.setAttribute('aria-expanded', String(state.advanced)); advancedToggle.setAttribute('aria-controls', 'extension-advanced');
    advancedToggle.addEventListener('click', () => {
      state.advanced = !state.advanced; save();
      advancedToggle.classList.toggle('is-open', state.advanced); advancedToggle.setAttribute('aria-expanded', String(state.advanced)); fold(advanced, state.advanced);
    }, { signal });
    const registryToggle = ui.h('button', 'extension-advanced-toggle extension-registry-toggle' + (registryOpen ? ' is-open' : ''), S.registryLabel) as HTMLButtonElement; registryToggle.type = 'button';
    registryToggle.setAttribute('aria-expanded', String(registryOpen)); registryToggle.setAttribute('aria-controls', 'extension-registry');
    registryToggle.addEventListener('click', () => { registryOpen = !registryOpen; fold(registryPanel, registryOpen); registryToggle.classList.toggle('is-open', registryOpen); registryToggle.setAttribute('aria-expanded', String(registryOpen)); if (registryOpen) void loadRegistry(); }, { signal });
    const advanced = ui.h('div', 'extension-advanced'); advanced.id = 'extension-advanced'; advanced.hidden = !state.advanced;
    const field = (label: string, control: HTMLElement) => { const el = ui.h('label', 'extension-advanced-field'); el.append(ui.h('span', '', label), control); return el; };
    const text = (key: 'author' | 'keyword' | 'license', placeholder: string) => ui.input({ value: state[key], placeholder, onInput: value => { state[key] = value; state.page = 0; renderMarket(); save(); } });
    const license = text('license', 'MIT'); license.setAttribute('list', 'extension-licenses');
    licenseList = ui.h('datalist'); licenseList.id = 'extension-licenses';
    const since = ui.select({ value: String(state.sinceDays), options: [0, 7, 30, 90, 365].map(days => ({ value: String(days), label: S.sinceLabel(days) })), onChange: value => { state.sinceDays = Number(value); state.page = 0; renderMarket(); save(); } });
    const minimum = ui.input({ type: 'number', value: state.minDownloads ? String(state.minDownloads) : '', placeholder: '0', onInput: value => { state.minDownloads = Math.max(0, Number(value) || 0); state.page = 0; renderMarket(); save(); } }); minimum.min = '0';
    advanced.append(field(S.advancedAuthor, text('author', 'Pal AI Lab')), field(S.advancedKeyword, text('keyword', 'tts')), field(S.advancedLicense, license), field(S.advancedSince, since), field(S.advancedDownloads, minimum), licenseList);
    const registryBar = ui.rowbar(); registryBar.classList.add('extension-toolbar');
    const registryField = registryInput = ui.input({ value: registryDraft ?? registrySetting?.configured ?? '', placeholder: registrySetting?.registry ?? '', onInput: value => { registryDraft = value; } });
    registryField.setAttribute('aria-label', S.registryLabel);
    const saveRegistryButton = ui.button(S.registrySave, { onClick: async () => { const lock = ui.disable(saveRegistryButton); try { await saveRegistry(registryField.value, saveRegistryButton); } finally { lock.dispose(); } } });
    registryBar.append(registryField, saveRegistryButton);
    messageNodes.registry = ui.msgline(S.registryHelp); messageNodes.registry.setAttribute('role', 'status');
    const registryPanel = ui.h('div', 'extension-registry'); registryPanel.id = 'extension-registry'; registryPanel.hidden = !registryOpen;
    registryPanel.append(registryBar, messageNodes.registry);
    tagBar = ui.h('div', 'extension-tagbar'); tagBar.hidden = true;
    for (const type of ['pointermove', 'pointerdown'] as const) tagBar.addEventListener(type, event => { tagPointer = { x: event.clientX, y: event.clientY }; }, { signal });
    tagBar.addEventListener('pointerleave', () => { tagPointer = undefined; }, { signal });
    activeBar = ui.h('div', 'extension-active-filters'); activeBar.hidden = true;
    marketGrid = ui.h('div', 'extension-grid'); marketPager = ui.rowbar();
    const manual = ui.sheet({ title: S.manual }); messageNodes.manual = ui.msgline(); messageNodes.manual.setAttribute('role', 'status');
    let inputRevision = 0;
    const source = ui.segmented([{ value: 'npm', label: S.npm }, { value: 'local', label: S.local }], { value: state.source, onSelect: value => { inputRevision++; problems.hide(); message(kind, 'manual', ''); state.source = value as 'npm' | 'local'; state.input = input.value = ''; syncSource(); save(); } });
    const manualBar = ui.rowbar(); const input = ui.input({ value: state.input, onInput: value => { inputRevision++; state.input = value; } });
    const folder = ui.button(S.folder, { onClick: async () => { try { const path = await pickPath({ kind: 'directory', currentPath: input.value }, { signal }); if (path) { inputRevision++; state.input = input.value = path; } } catch (error) { if (!signal.aborted) problems.show(folder, errText(error)); } } });
    folder.classList.add('extension-manual-folder');
    manualBar.append(input, folder);
    const target = (): Target => { if (state.source === 'local' && state.input.trim()) return { path: state.input.trim() }; const value = parseInstallInput(state.input); if (!value) throw new Error(S.invalidInput); return value; };
    const owner = kind;
    const check = ui.button(S.check, { onClick: async () => { const revision = inputRevision, lock = ui.disable(check); try { const data = await post<{ name: string; version: string; kind: string }>('/api/extensions/check', { target: target(), kind: owner }, { signal }); if (revision === inputRevision && !signal.aborted) message(owner, 'manual', labelled(S.checkOk, joined(`${data.name}@${data.version}`, data.kind))); } catch (error) { if (revision === inputRevision && !signal.aborted) problems.show(check, errText(error)); } finally { lock.dispose(); } } });
    const install = ui.button(S.install, { variant: 'primary', onClick: async () => {
      const lock = ui.disable(install, check, input, folder, ...source.el.querySelectorAll<HTMLButtonElement>('button'));
      const pressed: Anchor = () => panel.querySelector('.extension-manual-install');
      try {
        const done = await operate('install', target(), owner, pressed, text => message(owner, 'manual', text));
        if (done && !signal.aborted) problems.show(pressed, done, 'ok');
      }
      catch (error) { if (!signal.aborted) problems.show(install, errText(error)); }
      finally { lock.dispose(); }
    } });
    install.classList.add('extension-manual-install');
    const manualActions = ui.rowbar(); manualActions.classList.add('extension-manual-actions'); manualActions.append(check, install, messageNodes.manual);
    const installHelp = ui.h('div', 'sh-desc extension-install-help');
    const help = { npm: ui.h('span', '', S.npmHelp), local: ui.h('span', '', S.localHelp) };
    installHelp.append(help.npm, help.local);
    // Both explanations keep their layout space, including when translated text wraps.
    function syncSource() {
      const local = state.source === 'local';
      input.placeholder = local ? '' : `@scope/cortico-${kind}-demo@1.2.3`;
      input.setAttribute('aria-label', local ? S.pathLabel : S.packageLabel);
      folder.setAttribute('aria-hidden', String(!local)); folder.disabled = !local;
      for (const [key, text] of Object.entries(help)) text.setAttribute('aria-hidden', String(key !== state.source));
    }
    syncSource();
    const row = ui.h('div', 'world-manual-source'); row.append(source.el, installHelp); manual.body.append(row, manualBar, manualActions);
    {
      restartRoot.replaceChildren(...(restartButton ? [restartButton] : []), ...(workspace ? [] : [messageNodes.restart]));
      if (!workspace) panel.append(restartRoot);
      const body = ui.h('div', 'world-catalog-body');
      const side = ui.h('aside', 'world-catalog-filters'); side.id = `${kind}-catalog-filters`;
      const toggle = ui.button(S.filterSidebar, { size: 'sm', onClick: () => {
        const open = side.hidden;
        const narrow = !!narrowFilters?.();
        if (narrow) narrowFiltersOpen = open; else state.filtersFolded = !open;
        body.classList.toggle('is-narrow', narrow);
        fold(side, open, { axis: narrow ? 'y' : 'x' }); toggle.setAttribute('aria-expanded', String(open)); save();
      } });
      syncFilterLayout = (animate = false) => {
        const narrow = !!narrowFilters?.(), open = narrow ? narrowFiltersOpen : !state.filtersFolded;
        // beside the results they fold sideways, so the column turns into a block on top once it has closed
        const settle = () => body.classList.toggle('is-narrow', !!narrowFilters?.());
        const was = toggle.getAttribute('aria-expanded') === 'true';
        toggle.setAttribute('aria-expanded', String(open));
        if (!animate) { settle(); side.hidden = !open; return; }
        if (open || !was) settle();
        if (open !== was) {
          const closing = fold(side, open, { axis: 'x' });
          if (!open) { if (closing) void closing.finished.then(settle, settle); else settle(); }
        }
      };
      syncFilterLayout(); toggle.setAttribute('aria-controls', side.id);
      filters.insertBefore(toggle, clear);
      // 类别在搜索栏上方横着一排(照 App Store 的分类条);放不下时两头有翻页的竖条
      const categoryList = ui.h('div', 'world-catalog-categories'); categoryList.setAttribute('role', 'group'); categoryList.setAttribute('aria-label', S.catalogCategory);
      // The buttons follow the index's categories, so they are built again when those change.
      let categoryButtons: HTMLButtonElement[] = [], builtFor = '';
      const buildCategories = () => {
        const ids = catalogCategoryIds(marketIndex.categories), key = ids.map(id => `${id}:${categoryName(id)}`).join('\n');
        if (key === builtFor) return;
        builtFor = key;
        categoryButtons = ids.map((value, i) => {
          const button = ui.button('', { onClick: () => selectCategory(value) });
          button.dataset.category = value; button.replaceChildren(icon(doc, categoryIcon(value)), ui.h('span', '', categoryName(value)));
          // The icon takes the category's own colour.
          if (value !== 'all') button.dataset.tone = categoryTone(value, i - 1);
          return button;
        });
        categoryList.replaceChildren(...categoryButtons);
      };
      const chips = scrollStrip(categoryList, 'world-catalog-chipbar'), chipBar = chips.el;
      // 换了类别时把它滚进类别条里看得见的地方，两头留出渐隐的宽度；
      // 类别条还没排出来(页面刚切过来)时等到有宽度再滚。只在类别变了时滚，不打断手动拖动
      let shownCategory: CatalogCategory | undefined;
      const revealCategory = (value: CatalogCategory, tries: number) => {
        const button = categoryButtons.find(item => item.dataset.category === value);
        if (!button || button.hidden || signal.aborted) return;
        if (!categoryList.clientWidth) { if (tries) win.requestAnimationFrame(() => revealCategory(value, tries - 1)); return; }
        shownCategory = value;
        const room = 36, list = categoryList.getBoundingClientRect(), chip = button.getBoundingClientRect();
        const shift = chip.left < list.left + room ? chip.left - list.left - room : chip.right > list.right - room ? chip.right - list.right + room : 0;
        if (shift) categoryList.scrollLeft += shift;
      };
      paintCategories = () => {
        buildCategories();
        for (const button of categoryButtons) {
          const value = button.dataset.category as CatalogCategory, count = catalogHits(state).filter(hit => inCategory(hit.tags, value)).length;
          button.setAttribute('aria-pressed', String(state.catalogCategory === value));
          button.hidden = state.fetched && !count && value !== 'all' && state.catalogCategory !== value;
        }
        // 其他 alone sorts nothing: without categories from the index the row stays away
        chipBar.hidden = categoryButtons.every(button => ['all', 'other'].includes(button.dataset.category!) || button.hidden);
        chips.paint();
        if (shownCategory !== state.catalogCategory) revealCategory(state.catalogCategory, 60);
      };
      for (const [button, mark, label] of [[advancedToggle, 'sliders', S.advancedSearch], [registryToggle, 'globe', S.registryLabel]] as const) {
        button.classList.add('world-catalog-toggle'); button.replaceChildren(icon(doc, mark));
        button.setAttribute('aria-label', label); attachHint(button, label);
        filters.insertBefore(button, clear);
      }
      // The toolbar's secondary actions are icons with name tags, so the row fits beside the search field.
      const refresh = filters.lastElementChild as HTMLButtonElement;
      for (const [button, mark, label] of [[toggle, 'sidebar', S.filterSidebar], [clear, 'close', S.clearFilters], [refresh, 'refresh', S.refresh]] as const) {
        button.className = 'world-catalog-toggle'; button.replaceChildren(icon(doc, mark));
        button.setAttribute('aria-label', label); attachHint(button, () => (button === clear && clear.disabled ? S.noFilters : label));
      }
      clear.classList.add('extension-clear');
      refreshControl = refresh; refresh.classList.toggle('is-spinning', refreshing > 0);
      const warnings = warningControl = ui.h('button', 'world-catalog-toggle') as HTMLButtonElement; warnings.type = 'button';
      warnings.append(icon(doc, 'warning')); warnings.setAttribute('aria-label', S.hideWarnings); attachHint(warnings, S.hideWarnings);
      warnings.addEventListener('click', toggleWarnings, { signal });
      filters.insertBefore(warnings, refresh);
      // The search field is one group; the sort, the page size and the icon buttons another. A narrow toolbar
      // moves the second group to its own line whole, and a narrower one moves the icon buttons together to a third.
      const [searchField, sortPicker, sizeField, ...buttons] = [...filters.children] as HTMLElement[];
      const queryGroup = ui.h('div', 'world-catalog-query'), actionGroup = ui.h('div', 'world-catalog-actions'), buttonGroup = ui.h('div', 'world-catalog-buttons');
      queryGroup.append(searchField!); buttonGroup.append(...buttons); actionGroup.append(sortPicker!, sizeField!, buttonGroup);
      filters.replaceChildren(queryGroup, actionGroup);
      const installation = ui.segmented([{ value: 'all', label: S.catalogCategories.all }, { value: 'installed', label: S.alreadyInstalled }, { value: 'available', label: S.notInstalled }], {
        value: state.installation, onSelect: value => { state.installation = value as CategoryState['installation']; state.page = 0; renderMarket(); save(); },
      });
      installation.el.classList.add('world-catalog-installation');
      side.append(installation.el, tagBar);
      const manualFold = ui.h('details', 'world-manual') as HTMLDetailsElement; manualFold.addEventListener('toggle', showProblems, { signal }); const manualHead = ui.h('summary'); manualHead.append(ui.h('span', 'chev'), S.manual); manualFold.append(manualHead, manual.body);
      manualFold.open = manualOpen;
      scrollRoot.replaceChildren(activeBar, marketGrid, marketPager, manualFold);
      body.append(side, scrollRoot);
      panel.append(messageNodes.list, chipBar, filters, advanced, registryPanel, body);
    }
    for (const area of Object.keys(state.messages)) paintMessage(area);
    paintListProblems(); paintRestartNote();
    renderRestart();
    if (!renderMarket()) scrollRoot.scrollTop = keptScroll;
    reflow?.play(marketGrid);
  }
  if (root) {
    root.append(panel);
    root.addEventListener('wheel', event => {
      const target = event.target as Element;
      if (target.closest('.world-catalog-scroll, .world-catalog-filters, select, textarea')) return;
      const own = scrollerOf(target); if (own && root.contains(own) && own !== root) return;
      wheelInto(scrollRoot, event);
    }, { passive: false, signal });
    lifecycle.add(save);
    // Kept by the card at the top (the results draw in stages); a filter or the search, outside the list, also ends the wait.
    scrollKeeper = keepScroll(scrollRoot, `catalog:${kind}`, signal, { within: root, anchor: { selector: ':scope .extension-market-card[data-name]', key: card => card.dataset.name } });
    // 只看宽度变化
    let panelWidth = panel.clientWidth;
    if (typeof win.ResizeObserver === 'function') { const observer = new win.ResizeObserver(() => {
      if (!panel.clientWidth || panel.clientWidth === panelWidth) return;
      panelWidth = panel.clientWidth;
      for (const row of marketGrid.querySelectorAll<HTMLElement>('.extension-card .extension-tag-row')) if (!row.classList.contains('is-open')) foldTags(row);
    }); observer.observe(panel); lifecycle.add(() => observer.disconnect()); }
    render();
    void load();
    if (!workspace?.deferCatalog) readCatalog();
    try { const marker = win.sessionStorage.getItem(storageKey + ':restart'); if (marker) { showRestarting(true); watchRestart(JSON.parse(marker)); } } catch { /* Invalid recovery marker. */ }
  }
  const activate = () => {
    scrollKeeper?.restore(); renderInView(); showProblems();
    readCatalog();
    // Whether a provider is in use depends on the connections under Settings, which may have changed.
    if (kind === 'provider') void load();
  };
  function setRemote(worlds: readonly RemoteWorldView[]) {
    const next = new Map(worlds.map(world => [world.package.name, world]));
    // Connecting and disconnecting changes nothing the market shows.
    const shownAs = (map: ReadonlyMap<string, RemoteWorldView>) => JSON.stringify([...map].map(([name, world]) => [name, world.package.version, deviceName(world.hub)]));
    const changed = shownAs(next) !== shownAs(remote);
    remote = next;
    if (changed) renderMarket();
  }
  return { details, remove, activate, restart, refresh: load, setRemote, worldDetails };
}
