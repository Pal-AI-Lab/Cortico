import type { ProviderHubApi as ProviderHub } from '../providers/hub-api.ts';
import type { ContextRecord } from '../protocol/open-responses/context.ts';
import type { EnvPromptOrigin } from '../core/prefix.ts';
/**
 * WebApp 是独立于 agent 的 WebUI 服务。Express、HTTP 与
 * WebSocket 共用端口；聊天协议由控制台对话 World 实现。
 *
 * 依赖通过本文件的窄接口注入，WebApp 不导入 core。
 */
import { createServer, type Server } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { AVATAR_FILE } from '../deploy.ts';
import type { AddressInfo, Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import type {
  EventEnvelope, EventRangeQuery, EventStoreReader, Logger,
  ConfigGroup, ConfigValues, WorldWebUiDecl,
  LogRecord, OwnedStoragePart, StoragePart, ToolSchema, ToolTag, RunPhase,
} from '../core/types.ts';
import type { ProviderAuth, ProviderDescribe } from '../providers/base.ts';
import type { SessionStats } from '../core/sessions.ts';
import type { UsageAggregate, UsageBucketOption } from '../core/cost.ts';
import type { UsageRateSource } from '../core/usage-rates.ts';
import { estimateMessagesTokens, readTextFile } from '../core/util.ts';
import { replaceFile } from '../core/fs-busy.ts';
import { blobScheme } from '../core/blobs.ts';
import { coerceGroupValues } from '../core/config-schema.ts';
import { isLanguage, languageTag, LocalizedError, systemLanguage, type Language } from '../core/language.ts';
import { serverText } from './strings.ts';
import { logPredicate, readRunsIndex, readTailRecordsWhere } from './files.ts';
import { AUTH_KEY_FILE, WebUiAuth, SESSION_COOKIE, SESSION_COOKIE_MAX_AGE_SEC, cookieValue } from './auth.ts';
import { buildDiagnostics, DIAGNOSTICS_TAIL, type DiagnosticsEndpoint } from './diagnostics.ts';
import { WebUiAssets, WebUiPageRegistry, type WebUiPageSource } from './webui-pages.ts';
import { THEME_FILE, readDeploymentTheme, writeDeploymentTheme } from './theme-store.ts';
import { WORLD_LAYOUT_FILE, readDeploymentWorldLayout, writeDeploymentWorldLayout, type WorldLayoutReadProblem } from './world-layout-store.ts';
import { checkFrameworkRelease } from './framework-release.ts';
import { THEME_SCRIPT_ID, type InjectedTheme, type StoredTheme } from './shared/theme.ts';
import { EXTENSION_ASSET_PREFIX, extensionAssetSegment, type ExtensionWebUiAsset } from '../extensions/manifest.ts';
import { PREVIOUS_CONTRACT_PANEL_ROUTE, previousContractPagesOnly } from '../extensions/previous-contract.ts';
import {
  WEBUI_AUTH_HEADER, WEBUI_LAMPS_ROUTE, WEBUI_LANGUAGE_HEADER, WEBUI_LANGUAGE_QUERY, WEBUI_PROTOCOL_VERSION,
  PROVIDERS_LAMP_ID,
  isBinaryResult, isFileResult,
  type WebUiFileResult, type WebUiLamp, type WebUiStream,
} from './shared/webui-protocol.ts';
import {
  PATH_PICKER_ROUTE,
  type PathPicker,
  type PathPickerOptions,
} from './shared/path-picker.ts';
import { LINK_PATH, MESSAGE_LIMIT_BYTES } from '../link/protocol.ts';
import {
  nativePathPicker,
  parsePathPickerOptions,
  PathPickerRequestError,
  PathPickerUnavailableError,
  validatePickedPath,
} from './path-picker.ts';





/**
 * 调试通道依赖(窄接口,不import core):session/事件/运行日志的实时观察接缝。
 * on*系列在WebApp构造时各注册一次;WebApp内部维护调试客户端集合做广播。
 */
export interface WebAppDebugDeps {
  /** WebApp 不修改返回的 session 消息数组。 */
  sessionMessages(): readonly ContextRecord[];
  /** 当前的合成开头；为空时返回空数组，不写入 session 记录。省略时时间线不标注开头。 */
  sessionHead?(): ContextRecord[];
  onSessionAppend(cb: (msg: ContextRecord, index: number) => void): void;
  onSessionReset(cb: (messages: ContextRecord[]) => void): void;
  onEvent(cb: (e: EventEnvelope) => void): void;
  onRunlog(cb: (entry: LogRecord) => void): void;
  /** 主循环的 RunPhase 变化;缺席时状态帧里的 loop.phase 只随其他帧更新。 */
  onRunPhase?(cb: (phase: RunPhase) => void): void;
  /** 当前 run id;/api/log 缺省读它的 log.jsonl */
  runId?(): string;
  /** 主循环当前工具表schema(run()前为空数组) */
  toolSchemas(): Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
  /** 当前活跃端点;没有时为 null。诊断包收它。 */
  activeEndpoint?(): DiagnosticsEndpoint | null;
}

/** session观察注册表的窄接口(core/sessions.ts的SessionTracker天然满足) */
export interface WebAppSessionsDeps {
  list(): SessionStats[];
  messages(id: string): readonly ContextRecord[] | null;
  onChange(cb: () => void): void;
}

export type { OwnedStoragePart, StoragePart };

export interface WorldInfo {
  /** Worldid(装配层给的那个,如 console) */
  id: string;
  /** 已挂载到 core 并在当前进程运行。 */
  status: 'active';
  /** 人类可读名(来自装配层的 World 目录;目录没列的 World 缺省用 id) */
  label?: string;
  /** Persona定义的渠道;false/缺省 = 部署侧选配的外挂 */
  declared?: boolean;
  /**
   * 当前对 agent 可见。false = 三要素已撤下(事件不再唤醒 agent),但 World**照常运行**:
   * 连接不断、它持有的页面照常工作。
   */
  visible?: boolean;
  /** 当前系统前缀和工具声明尚未按新的可见性重载。 */
  prefixDrifted?: boolean;
  /** 人工撰写的环境提示词描述 */
  envPrompt: string;
  /** Environment rendering failed; the World can still be running. */
  envPromptError?: string;
  /** 相对persona/的工作区目录(如 worlds/<Worldid>) */
  workspace: string;
  /** World 工具名清单 */
  tools: string[];
  /**
   * World 声明的 WebUI 表面：状态灯、徽标、专用面板、链接和可调配置组。
   * WebUI 路由不依赖 World id。
   */
  lamps?: WorldWebUiDecl['lamps'];
  badges?: WorldWebUiDecl['badges'];
  links?: WorldWebUiDecl['links'];
}

/**
 * 本地已有实现但当前未激活的 World。激活写回 config.json 的 `worlds.<id>.enabled`
 * 并立即挂载,不重启进程。
 */
export interface InactiveWorldInfo {
  id: string;
  status: 'inactive';
  label: string;
  /** 是否由Persona声明；false 表示部署侧选配 World。 */
  declared: boolean;
  /** 没能运行的理由(启动期 `start()` 抛错,或运行中读取环境段或 `tools()` 失败),原样显示;停用的没有。 */
  reason?: string;
}

/** Persona已声明、但当前部署未提供实现的 World。仅出现在 WebUI 目录中。 */
export interface UnavailableWorldInfo {
  id: string;
  status: 'missing';
  label: string;
  declared: boolean;
  /** 为什么装不上,原样显示 */
  reason: string;
}

export type WebUiWorldInfo = WorldInfo | InactiveWorldInfo | UnavailableWorldInfo;

/**
 * 一个装在 `extensions/` 下的包。`state` 是本进程的加载结果对照此刻磁盘:
 * `pending-restart` = 磁盘上的包本进程没加载,或加载的是另一个版本,重启进程后加载;
 * `removed` = 本进程加载过、现已卸载;`idle` = bot 包装了但这份部署没引用它。
 */
export interface ExtensionInfo {
  name: string;
  /** extensions/package.json 里的版本范围或 `link:` 路径 */
  spec: string;
  /** 磁盘上已安装的版本；卸载后缺席 */
  installedVersion?: string | null;
  version: string | null;
  description?: string;
  /** manifest 里的类别(`world` / `provider` / `bot`);解析不出 manifest 时缺席 */
  kind?: 'world' | 'provider' | 'bot';
  /** 扩展声明的契约版本 */
  api?: number;
  /** 包声明了浏览器端产物 */
  webUiClient: boolean;
  /** 浏览器端产物:没声明 / 在发 / 声明了但文件不在 */
  webUi?: 'none' | 'served' | 'missing';
  loaded: boolean;
  reason?: string;
  /** manifest 的 warning 与引用内建实现文件的提示,按请求语言 */
  warnings?: string[];
  worldId?: string;
  label?: string;
  state: 'loaded' | 'failed' | 'pending-restart' | 'removed' | 'idle';
  /** 本机 package.json 里的详情字段(显示名、许可证、链接、依赖…),与 npm 包文档同形 */
  metadata?: Partial<ExtensionPackageDetail>;
  /** 第一作者的名字(`authors[0]`) */
  author?: string;
  /** package.json 的 `author` 与 `contributors`,按名字去重;名字照作者写的,不拆 */
  authors?: ExtensionAuthor[];
  /** 随框架提供,不能卸载;`name` 形如 `builtin:<kind>:<id>`,不是 npm 包名 */
  builtin?: boolean;
  /** 代码所在目录;内建条目是框架检出,已装包缺席(在扩展目录下) */
  location?: string;
  /** 在本进程生效:World 已挂载、provider 已注册、bot 是这份部署在用的那个 */
  enabled?: boolean;
  /** World:已挂载但对 agent 隐藏 */
  hidden?: boolean;
  /** 包声明了合格的图标,`GET /api/extensions/icon?name=<包名>` 提供它 */
  icon?: boolean;
  /** 官方索引拉黑了这个包时是原因,按请求语言 */
  blocked?: string;
  /** 装在哪台机器上;只有经 Hub 看两台机器合起来的列表时才有。 */
  place?: ExtensionPlace;
}

/** `core`:Core 那台机器;`hub`:这个 App 所在的机器,它的 World 经 Cortico Link 连到 Core。 */
export type ExtensionPlace = 'core' | 'hub';

/**
 * 搜索结果里的一条。`displayName` 与 `tags` 起的字段来自官方索引(见 `WebAppMarketDeps`),索引读不到时缺席;
 * 其余来自 registry 的搜索端点。契约版本、体积、版本史这些要另取包文档，见 `ExtensionPackageDetail`。
 */
export interface ExtensionSearchHit {
  name: string;
  version: string;
  /** 索引里有这一语言的 `locales` 时换成它 */
  description: string;
  /** 这个版本的发布时间 */
  date?: string;
  publisher?: string;
  /** npm 维护者账号 */
  maintainers?: string[];
  license?: string;
  keywords?: string[];
  /**
   * npm 的下载量,所有版本合计,统计截至 UTC 昨天。`month` 是近 30 天,`week` 是近 7 天,`total` 是近一年;
   * `recent` 与 `previous` 是榜单统计窗口(`MarketIndex.window`)的最近一段与再往前一段。没答上来的项缺席。
   */
  downloads: { total?: number; month?: number; week?: number; recent?: number; previous?: number };
  /** 第一次发布的时间 */
  created?: string;
  /** npm 上依赖这个包的包数 */
  dependents: number;
  links: { npm?: string; repository?: string; homepage?: string };
  installed: boolean;
  /** 按哪一类关键字搜到的(`cortico-world` → world,`cortico-provider` → provider,`cortico-bot` → bot) */
  kind?: 'world' | 'provider' | 'bot';
  /** `cortico.displayName`,按请求语言取 `locales` */
  displayName?: string;
  /** package.json 的 author,只取名字 */
  author?: string;
  /** package.json 的 `os` */
  os?: string[];
  /** 图标与截图的地址(`GET /api/extensions/market-file`) */
  icon?: string;
  screenshots?: string[];
  /** 截图下载完之前垫的底色(`#rrggbb`,整张的平均色),与 `screenshots` 一一对应,没有的是空串 */
  screenshotColors?: string[];
  summary?: ExtensionSummary;
  /** 标签 id:作者声明的、keywords 里的普通标签、粘住的警示标签与官方加的,减去官方删的 */
  tags?: string[];
  /** 官方对这个包的说明,按请求语言 */
  note?: string;
  certified?: boolean;
  /** npm 维护者里有官方账号,且 repository 在官方的 GitHub 账号下 */
  official?: boolean;
  /** 首次发布在索引的 `newDays` 天之内 */
  isNew?: boolean;
  /** 取代这个包的新包名 */
  supersededBy?: string;
  rating?: ExtensionRating;
}

/**
 * 索引仓 catalog.json 从包的自描述算出的能力摘要:World 有 `tools` 与 `events`(个数),供应商有 `protocols`、`auth`、
 * `input` 与 `local`,Bot 有 `worlds`(个数)与 `memory`(Memory 名)。
 */
export interface ExtensionSummary {
  tools?: number;
  events?: number;
  /** 全部声明工具的定义估算的 token 数。 */
  toolTokens?: number;
  /** 环境提示词模板原文估算的 token 数。 */
  envPromptTokens?: number;
  protocols?: string[];
  auth?: ProviderAuth[];
  input?: Array<ProviderDescribe['input'][number]>;
  local?: boolean;
  worlds?: number;
  memory?: string;
}

/** 包的自描述(`ExtensionDescribeFile`),给人看的文字已按请求语言取好。 */
export interface ExtensionDescribe {
  tools?: Array<{ name: string; description: string; summary?: string; tags: ToolTag[] }>;
  events?: Array<{ type: string; description: string }>;
  provider?: { protocols: string[]; auth: ProviderAuth[]; local: boolean; input: Array<ProviderDescribe['input'][number]> };
  bot?: { worlds: string[]; memory?: { name: string; form: string } };
  prompts?: Array<{ key: string; title: string; role?: 'envPrompt' | 'prefix'; content: string }>;
}

/** 包的一位作者。 */
export interface ExtensionAuthor {
  name: string;
  url?: string;
}

/** 安装前要提醒的:警示标签(名称与说明按请求语言)、官方说明与拉黑原因。 */
export interface ExtensionRisk {
  warnings: Array<{ id: string; label: string; hint: string }>;
  note?: string;
  blocked?: string;
}

/**
 * 公式的 MathML 树(索引仓发布时用 Temml 从 TeX 转好):`t` 是元素名,`a` 是属性,`c` 是子节点或文字。根是 `math`。
 * 元素、属性、类名与样式都是白名单上的(Core 读时再查一遍),页面照着建 MathML 元素，浏览器自己画。
 */
export interface MarketMathNode { t: string; a?: Record<string, string>; c?: Array<MarketMathNode | string> }

/**
 * 一段文字里的一截:`href` 是外部链接(https,编辑合并前审过);`strong`、`em`、`del`、`code` 是加粗、斜体、删除线、行内代码;
 * `note` 是脚注标注的序号(文字就是这个数),对应文末 `notes` 的第几条;`math` 是行内公式(文字是 TeX 源码)。
 * 文字里的 "\n" 是作者写的换行。
 */
export interface MarketTextRun { text: string; href?: string; strong?: true; em?: true; del?: true; code?: true; note?: number; math?: MarketMathNode }

/** 列表的一项:`runs` 是第一段,`blocks` 是后面的段落与嵌套的列表;`checked` 是任务列表的勾。 */
export interface MarketListItem { runs: MarketTextRun[]; checked?: boolean; blocks?: MarketArticleBlock[] }

/**
 * 文章的一块,由索引仓从作者的 Markdown 解析出来(scripts/markdown.mjs)。`lede` 是导语;`h` 的 `level` 是 2、3、4;
 * `steps` 是有序列表(`start` 是第一项的序号)、`list` 是无序列表;`table` 的 `head` 是表头,`align` 是各列的对齐;
 * `image` 是稿子自带的配图;`rule` 是分割线;`math` 是独占一段的公式;`notes` 是放在最后的脚注;`quote` 里面还是块。
 */
export type MarketArticleBlock =
  | { kind: 'lede' | 'p'; runs: MarketTextRun[] }
  | { kind: 'h'; level: 2 | 3 | 4; runs: MarketTextRun[] }
  | { kind: 'quote'; blocks: MarketArticleBlock[] }
  | { kind: 'list'; items: MarketListItem[] }
  | { kind: 'steps'; start?: number; items: MarketListItem[] }
  | { kind: 'table'; head?: MarketTextRun[][]; align?: Array<'left' | 'center' | 'right' | null>; rows: MarketTextRun[][][] }
  | { kind: 'image'; src: string; caption?: string; color?: string }
  | { kind: 'rule' }
  | { kind: 'math'; tex: string; math: MarketMathNode }
  | { kind: 'notes'; items: Array<{ runs: MarketTextRun[] }> };

/** 一排包的样式:两行小条、大卡片、带名次的三行小条。 */
export type MarketShelfStyle = 'lockups' | 'tiles' | 'ranked';

/**
 * 所有货架都可以有的:换掉默认标题的 `title` / `subtitle`,底色 `tint`(`#rrggbb`,页面按主题调深浅),
 * 标题与「查看全部」的文字颜色 `color`(`#rrggbb`,原样用;不给时标题带一点底色、「查看全部」是主题色)。
 */
export interface MarketShelfLook { title?: string; subtitle?: string; tint?: string; color?: string }

/**
 * 页面上的一个货架,按布局的顺序排。货架在索引里定义一次(`id`),发现页与各类别页都可以放同一个。内容从哪来:
 * `happening` 是开发者走 PR 投的稿子,不自动生成(`kinds` 只取介绍或活动);`collection` 是编辑挑的包;
 * `packages` 按条件现挑(某个类别的、都带 `tags`、只要认证或官方的、按哪个榜单排、几个);`chart` 是榜单。
 */
export type MarketShelf = { id: string } & (
  | ({ type: 'happening'; kinds?: Array<'story' | 'event'> } & MarketShelfLook)
  | ({ type: 'collection'; title: string; packages: string[]; style: MarketShelfStyle } & MarketShelfLook)
  | ({ type: 'chart'; chart: 'hot' | 'rising' | 'new' | 'rated'; style: MarketShelfStyle } & MarketShelfLook)
  | ({ type: 'packages'; title: string; style: MarketShelfStyle; query: { category?: string; tags?: string[]; certified?: boolean; official?: boolean; sort?: 'hot' | 'rising' | 'new' | 'rated'; limit?: number } } & MarketShelfLook));

/** 市场的一个媒体文件:缓存目录里的文件,或存不进缓存时下载到的内容。 */
export type MarketFile = { type: string } & ({ file: string } | { body: Buffer });

/** 不挂扩展的稿子的署名:名字与头像(本机地址)。 */
export interface MarketPostAuthor { name: string; avatar: string }

/** 发现页的编辑内容,文字已按请求语言取好。引用的包不在市场列表里时,页面不显示那一项。 */
export interface MarketFeed {
  /**
   * 头图轮播:每张连着一篇文章;`poster` 是封面图,`video` 是可选的 AV1 视频。挂扩展的有 `package`,不挂的有 `author`。
   * `eyebrow` 是编辑挂的眉题类型(`guide`、`new`……,页面按语言换成文字;认不出或没有时显示 `kind`),文章里也显示同一个。
   * 页面每次随机排、最多显示 10 张;一张都没有时用内置的兜底头图。
   */
  heroes: Array<{ id: string; package?: string; author?: MarketPostAuthor; kind: 'story' | 'event'; eyebrow?: string; title: string; subtitle: string; starts?: string; ends?: string; poster: string; posterColors?: string[]; video?: string; article: MarketArticleBlock[] }>;
  /** 「正在发生」里的稿子,新的在前:介绍(`story`)或活动(`event`);`starts` / `ends` 是 UTC 的上线与下架时间;`cover` 是封面图 */
  stories: Array<{ id: string; package?: string; author?: MarketPostAuthor; kind: 'story' | 'event'; eyebrow?: string; title: string; body: string; starts?: string; ends?: string; cover: string; coverColors?: string[]; article: MarketArticleBlock[] }>;
  /** 页面(`discover`、`category:<类别 id>`)→ 货架;没有布局时缺席,页面用自己的默认货架 */
  pages?: Record<string, MarketShelf[]>;
}

/** 官方索引词表里的一个标签,名称与悬停说明按请求语言;没有 `style` 的是普通标签。 */
export interface MarketTag {
  label: string;
  hint: string;
  style?: 'official' | 'notice' | 'warning';
}

/** 市场的一个类别：带 `tags` 里任一个标签的包在这个类别里。名称与说明按请求语言。 */
export interface MarketCategory {
  id: string;
  label: string;
  hint: string;
  tags: string[];
}

/** 搜索回应里的官方索引;读不到时 `tags` 为空,`error` 是原因。 */
export interface MarketIndex {
  /** 按词表顺序 */
  tags: Record<string, MarketTag>;
  /** 按显示顺序;读不到索引时缺席 */
  categories?: MarketCategory[];
  /** 「新品」算首次发布后多少天 */
  newDays?: number;
  error?: string;
  /** 这次没读到市场数据、用的是上次读到的那一代时,这次读取失败的原因 */
  stale?: string;
  /** 下载量 `recent` / `previous` 的统计窗口,UTC 日期,含两端 */
  window?: { from: string; to: string; previousFrom: string; previousTo: string };
}

/** 读市场数据用的源:`configured` 是扩展页配的,没配时 null;`base` 是实际读的那一处。 */
export interface MarketIndexBase {
  configured: string | null;
  base: string;
}

/** 包在索引仓讨论区那一帖:首楼的喜欢、不喜欢与评论数(含回复)。 */
export interface ExtensionRating {
  up: number;
  down: number;
  comments: number;
  /** 讨论帖网址 */
  discussion?: string;
  /** 本机登录的 GitHub 账号投的票 */
  mine?: 'up' | 'down';
}

/** 讨论帖里的一条评论;`id` 是 GitHub 的节点 id,`body` 是 Markdown。 */
export interface ExtensionComment {
  id: string;
  author: string;
  avatar?: string;
  body: string;
  createdAt: string;
  /** 对这条评论的回复,只有一层,旧的在前 */
  replies?: ExtensionComment[];
}

/** 一页评论,新的在前;`next` 是下一页的 cursor,缺席就是到底了。 */
export interface ExtensionCommentPage {
  comments: ExtensionComment[];
  /** 顶层评论数 */
  total: number;
  /**
   * 一页最多几条顶层评论:一共 `ceil(total / pageSize)` 页。登录后实时读时被管理员隐藏的评论计入 `total` 但不列出,
   * 那一页就少几条,页数不变。
   */
  pageSize: number;
  next?: string;
  /** 讨论帖网址;包还没有讨论帖时缺席 */
  discussion?: string;
}

/** 本机登录的 GitHub 账号;没登录时 `login` 缺席。 */
export interface GithubAccount {
  login?: string;
  avatar?: string;
}

/** 设备码登录:用户在 `verificationUri` 输入 `userCode`。 */
export interface GithubDeviceCode {
  userCode: string;
  verificationUri: string;
  /** 秒 */
  expiresIn: number;
  /** 秒;查 `GET /api/extensions/github` 的间隔 */
  interval: number;
}

export interface ExtensionUpdateResult {
  updates: Array<{ name: string; installedVersion: string; latestVersion: string; problems: string[] }>;
  errors: Array<{ name: string; error: string }>;
}

/** 一个 npm 包的详情。操作员点开某条搜索结果时才取。 */
export interface ExtensionPackageDetail {
  name: string;
  /** dist-tag `latest` 指的版本,或请求里指定的版本 / dist-tag */
  version: string;
  /** 这个版本 manifest 的 `cortico.displayName` */
  displayName?: string;
  description?: string;
  license?: string;
  keywords?: string[];
  /** latest 版本的发布时间 */
  published?: string;
  /** 这个包第一次发布的时间 */
  created?: string;
  versionCount: number;
  /**
   * registry 包文档 versions 里的全部版本,按发布时间新的在前;`problems` 是这个版本装不了的理由,
   * `warnings` 是装得了的版本的 manifest warning;`needsFramework` 是这个版本要求的、比本框架新的 Cortico 版本
   */
  history: Array<{ version: string; date: string; problems?: string[]; needsFramework?: string; warnings?: string[] }>;
  /** npm 上标了 deprecated 时是那句话 */
  deprecated?: string;
  /** package.json 的 cortico 块解析通过时给出 */
  manifest?: { kind: 'world' | 'provider' | 'bot'; api: number; webUiClient?: string; webUiStyle?: string };
  /** 解析不通过的理由,与本机装载时用的是同一套判据 */
  problems?: string[];
  warnings: string[];
  /** 本进程对这个包所属那一类的契约版本;manifest 解析不通过时缺席 */
  frameworkApi?: number;
  /** `engines.node` */
  engines?: string;
  /** package.json 的 `os` */
  os?: string[];
  unpackedSize?: number;
  fileCount?: number;
  dependencies: string[];
  maintainers: string[];
  /** package.json 的 author,只取名字。 */
  author?: string;
  /** npm registry 的 _npmUser.name。 */
  publisher?: string;
  /** npm 页面只在包文档里有;本机 package.json 给出的详情没有它 */
  links: { npm?: string; repository?: string; homepage?: string; bugs?: string };
  installed: boolean;
  /** 已安装时 extensions/package.json 里写的那个版本范围 */
  installedSpec?: string;
  /** 以下来自官方索引的 `packages/<包名>.json`,读不到时缺席。`describe` 只在索引扫到的正是这个版本时给出。 */
  describe?: ExtensionDescribe;
  /** 版本号 → 这一版的更新说明(Markdown) */
  changelog?: Record<string, string>;
  /** 完整更新日志的地址 */
  changelogUrl?: string;
}

/** 装 npm 上的包(可带版本或 dist-tag),或本机一个含 package.json 的目录。 */
export type ExtensionInstallTarget = { name: string; version?: string } | { path: string };

/** 一次安装的结果。 */
export interface ExtensionInstallResult {
  /** 一句结果描述(含 pnpm 输出尾部) */
  output: string;
  /** false = 这次装上的包已在本进程加载;true = 重启进程后才加载,或加载失败 */
  restartRequired: boolean;
}

/**
 * 扩展面:清单、搜索、装卸。本进程没加载过的 World 包装上即加载;其余安装(更新、卸载后重装、
 * provider 包、bot 包)只改磁盘,重启进程后加载。
 */
export interface WebAppExtensionDeps {
  list(language: Language): { dir: string; platform?: NodeJS.Platform; extensions: ExtensionInfo[] };
  updates(language: Language): Promise<ExtensionUpdateResult>;
  /** 该类关键字下 npm 上的全部包;不给 kind = world(`cortico-world`)。市场数据读不到时退回用它。 */
  search(kind?: 'world' | 'provider' | 'bot'): Promise<ExtensionSearchHit[]>;
  /** 已装扩展的包名 */
  installedNames?(): string[];
  /** 最近一次这一类的搜索翻到了上限,结果可能不全。 */
  searchPartial?(kind?: 'world' | 'provider' | 'bot'): boolean;
  /** 搜索用的 registry 地址。 */
  npmRegistry?(): Promise<string>;
  /** 扩展目录 .npmrc 里 `registry=` 行的值;没有这一行时 null。 */
  configuredRegistry?(): string | null;
  /** 改写扩展目录 .npmrc 的 `registry=` 行,空串删掉这一行;不是 http(s) 地址时抛 400 的 LocalizedError。 */
  setRegistry?(url: string): void;
  /** 单个包的详情(另取一次包文档);`version` 是版本号或 dist-tag,缺省 latest。 */
  packageInfo(name: string, version: string | undefined, language: Language): Promise<ExtensionPackageDetail>;
  /** 已装包声明的图标文件;没有时 null。 */
  icon?(name: string): { file: string; type: string } | null;
  /** 安装前只读 manifest 的检查;给了 `kind` 就要求类别一致。 */
  check?(target: ExtensionInstallTarget, kind: 'world' | 'provider' | 'bot' | undefined, language: Language): Promise<{ name: string; version: string; kind: string; linked?: boolean; os?: string[] }>;
  /**
   * 已加载扩展的浏览器端产物。服务端据此把页 id 映到 `/assets/extensions/<包>/<版本>/<文件>`
   * 并只发这几个文件;缺席 = 没有扩展带面板。每次请求现取,启动后加载的包排在后面。
   */
  webUiAssets?(): readonly ExtensionWebUiAsset[];
  /** 经上一版契约过渡层加载的扩展的页 id;只有这些页能走 `PREVIOUS_CONTRACT_PANEL_ROUTE`。 */
  previousContractPages?(): ReadonlySet<string>;
  install(target: ExtensionInstallTarget, language: Language): Promise<ExtensionInstallResult>;
  /** 返回一句结果描述(含 pnpm 输出尾部) */
  uninstall(name: string, language: Language): Promise<string>;
}

/**
 * 扩展市场:官方索引仓的标签、徽标、拉黑与讨论区,实现在 `src/extensions/market.ts`。
 * 要账号的操作没登录时抛 428、包还没有讨论帖时抛 409 的 LocalizedError。
 */
export interface WebAppMarketDeps {
  /**
   * 市场列表:这一类的包,滤掉拉黑的。市场数据从没读到过时改用 `npmSearch`,原因在 `index.error`,`npm` 为 true。
   */
  list(kind: 'world' | 'provider' | 'bot', npmSearch: () => Promise<ExtensionSearchHit[]>, installed: ReadonlySet<string>, language: Language): Promise<{ hits: ExtensionSearchHit[]; index: MarketIndex; npm?: boolean }>;
  /** 市场数据里这个包的多语言文字、自描述与更新日志合进包详情;读不到时详情原样返回。 */
  mergePackage(name: string, detail: Promise<ExtensionPackageDetail>, language: Language): Promise<ExtensionPackageDetail>;
  /** 安装前要提醒的风险;市场数据从没读到过时 null。 */
  risk(name: string, language: Language): Promise<ExtensionRisk | null>;
  /** 发现页的编辑内容 */
  feed(language: Language): Promise<MarketFeed>;
  /** 市场的媒体文件(`a/<哈希>.<扩展名>`);源上没有时 null,路径不合格式时抛 400 的 LocalizedError。 */
  file(path: string): Promise<MarketFile | null>;
  /** 已装包被拉黑时的原因 */
  blocked(name: string, language: Language): string | undefined;
  indexBase(): MarketIndexBase;
  /** 空串恢复默认;不是 http(s) 地址时抛 400 的 LocalizedError。 */
  setIndexBase(url: string): MarketIndexBase;
  account(): GithubAccount;
  /** 申请设备码,服务端在后台等授权,登上后 `account()` 有账号。 */
  login(): Promise<GithubDeviceCode>;
  logout(): void;
  /** `null` 撤回本账号的票 */
  vote(name: string, vote: 'up' | 'down' | null): Promise<ExtensionRating>;
  comments(name: string, cursor: string | undefined): Promise<ExtensionCommentPage>;
  /** `replyTo` 是顶层评论的 id */
  comment(name: string, body: string, replyTo: string | undefined): Promise<ExtensionComment>;
}

/** 规范关机 / 重启的账:本地步骤与外部状态分开记。 */
export interface WebAppShutdownReport {
  localComplete?: boolean;
  complete: boolean;
  steps: Array<{ label: string; ok: boolean; elapsedMs: number; detail?: string }>;
  externalChecks?: Array<{
    key: string;
    label: string;
    status: 'verified-ended' | 'still-live' | 'unknown';
    detail: string;
    manualAction: string;
  }>;
}

/** World 对 agent 的可见性(热开关;不影响 World 自身运行) */
export interface WebAppWorldVisibilityDeps {
  state(): { visibility: Record<string, boolean>; driftedWorlds: string[] };
  /** 返回一句结果描述,按 `language` */
  set(id: string, visible: boolean, language: Language): string;
}

/**
 * World 激活 / 停用 / 重启,全部热生效:装配层写回 `worlds.<id>.enabled`、按定义
 * 重建实例并挂进/撤出 core。未知 id 或前置检查失败抛错,信息原样给操作者。
 */
export interface WebAppWorldActivationDeps {
  /** 激活或停用;返回一句结果描述,按 `language`。 */
  set(id: string, enabled: boolean, language: Language): Promise<string>;
  /** 停下当前实例、按定义重建并重新启动;返回一句结果描述,按 `language`。 */
  restart(id: string, language: Language): Promise<string>;
}

/**
 * 面板中可直接修改、并参与 system 前缀组装的固定文本源。
 * scope 只有两档:人格侧(装配层/Persona声明的)与 World 侧——core 核心
 * 语义无关,不存在 core 归属的提示词模板。
 */
/** 编辑器旁注里的一个占位符:声明 + **此刻的实际展开值**(后者比描述直观得多)。 */
export interface PromptVarView {
  name: string;
  description: string;
  multiline?: boolean;
  /** 此刻会填进去的东西;没人报值时缺席(编辑器标红:模板里用了但没人填) */
  value?: string;
}

export interface PromptDocument {
  key: string;
  title: string;
  scope: 'persona' | 'world';
  description: string;
  content: string;
  revision: string;
  /** `envPrompt`=某 World 进前缀那份;`prefix`=顶层装配表 */
  role?: 'envPrompt' | 'prefix';
  /** 当前模板来源：部署覆盖、bot 包覆盖或 World 默认。保存写入部署覆盖。 */
  origin?: EnvPromptOrigin;
  vars?: PromptVarView[];
}

/** 前缀的一段。`sourceKey` 指向可编辑模板;没有 = 现拼的,编辑器标只读。 */
export interface PrefixSegmentView {
  title: string;
  text: string;
  sourceKey?: string;
}

export interface WebAppPromptDeps {
  /** 标题与说明按 `language`;key、内容与 revision 不随语言变。 */
  list(language: Language): PromptDocument[] | Promise<PromptDocument[]>;
  /** 回执按 `language`。`baseRevision` 过期时抛 `PromptRevisionConflict`,WebUI 据此回 409。 */
  write(key: string, content: string, baseRevision: string | undefined, language: Language): string;
  /** 删除部署覆盖，回落到 bot 包覆盖或 World 默认。 */
  reset?(key: string, language: Language): string;
  /**
   * 整条前缀的分段视图,**现拼**——不需要活 session。
   *
   * 这一点是有意的:编辑器要改的是**下一条 session 的前缀**,不是当前这条的历史
   * 快照。所以这里现场组装一份"如果现在开一条 session,前缀会长这样"。
   */
  prefix?(): Promise<PrefixSegmentView[]>;
}

/** 工具归属：core 为流程原语，persona 为 Persona 工具，world 的 id/label 指向对应 World。 */
export type ToolOwner =
  | { kind: 'core' }
  | { kind: 'persona' }
  | { kind: 'world'; id: string; label?: string };

export interface WebAppToolSchemasDeps {
  /** 归属方的显示名按 `language` 给。 */
  list(language: Language): Array<ToolSchema & { owner: ToolOwner }>;
}

export interface WebAppSessionControlDeps {
  /** 重读所有前缀源，只替换当前 session 的 system 消息。回执按 `language`。 */
  reloadPrefix(language: Language): Promise<string>;
}

/** `WebAppPromptDeps.write` 在 `baseRevision` 过期时抛的错;WebUI 回 409 并标 conflict。 */
export class PromptRevisionConflict extends Error {
  override readonly name = 'PromptRevisionConflict';
}

/**
 * WebUI 展示带版本历史的记忆介质时需要的三个形状。
 *
 * WebUI 只约束历史记录的展示形状;git、快照或无历史由人格实现选择。
 * TypeScript 结构化类型允许实现侧的既有类型直接满足这些接口。
 */
export interface WebUiHistoryEntry {
  hash: string;
  fullHash: string;
  author: string;
  email: string;
  date: string;
  message: string;
}

export interface WebUiCheckpointEntry {
  name: string;
  message: string;
  hash: string;
  date: string;
}

export interface WebUiMediumStatus {
  available: boolean;
  repo: boolean;
  /** 工作区有未提交改动 */
  dirty: boolean;
  head: string | null;
  lastCommit: WebUiHistoryEntry | null;
  tags: string[];
}

/** 存档点管理 */
export interface WebAppCheckpointDeps {
  list(): WebUiCheckpointEntry[];
  /** 新建:提交当前 + 打标记,返回结果描述 */
  create(name: string, note: string): string;
  /** 删除标记 */
  remove(name: string): string;
}

/** 分时段/范围的用量聚合(用量·成本页数据源) */
export type UsageReport = UsageAggregate & { rateSources?: Record<string, UsageRateSource> };

export interface WebAppUsageDeps {
  status?(): { pending: number; error: string | null };
  /** `days` 与补空桶的截止时刻按部署时区解释,由实现方给定时区。 */
  /** `rateSources` 是 `rates` 里各币种汇率的出处。 */
  aggregate(opts: { from?: string; to?: string; days?: number; bucket: UsageBucketOption; currency?: string; basis?: 'marginal' | 'equivalent'; dailyTokenDays?: number }):
    UsageReport | Promise<UsageReport>;
}


/**
 * 一组可调配置项的读写(所有者声明 schema,WebUI 通用渲染)。
 * 声明来自 core / Persona / 各 World,装配层收集后交进来。
 */
export interface WebAppConfigDeps {
  /** 全部配置组(带 JSON Schema 与当前值),标题与说明按 `language`;id、键与值不随语言变 */
  groups(language: Language): Array<{ group: ConfigGroup; values: ConfigValues }>;
  /** 按组提交:只接受该组 schema 里声明过的键。改了就写回 config.json。回执按 `language`。 */
  set(groupId: string, values: ConfigValues, language: Language): string;
  /** `x-options` 下拉的活选项;缺席或 kind 不认识给空表 */
  options?(kind: string, language: Language):
    | Array<{ value: string; label: string }>
    | Promise<Array<{ value: string; label: string }>>;
}

/** 别的设备上的一个 App,以及它名下的 World。 */
export interface WebAppLinkHub {
  id: string;
  app: { id: string; name: string; version: string };
  device: string;
  pairedAt: string;
  worlds: string[];
  connected: boolean;
}

/** Cortico Link:配对、设备与经它挂着的 World。 */
export interface WebAppLinkDeps {
  /** 不用鉴权就能读的那几项。 */
  info(): { id: string; name: string; link: string; version: string; pairing: boolean };
  pair(body: { code: string; app: WebAppLinkHub['app']; device: string }): { token: string; hub: string } | { failed: 'code' | 'wait' };
  /** 证明自己就是那台设备配对过的 Core;不认识这台设备时为 null。 */
  prove(hub: string, nonce: string): string | null;
  /** token 有效时是它属于的设备。 */
  authorize(token: string): { id: string } | null;
  createCode(): { code: string; expiresAt: string };
  cancelCode(): void;
  hubs(): WebAppLinkHub[];
  removeHub(id: string): Promise<void>;
  worlds(): Array<{ id: string; package: { name: string; version: string }; connected: boolean; hub?: { id: string; app: string; device: string } }>;
  removeWorld(id: string): Promise<void>;
  /** 面板里的路径选择框弹在 World 所在的机器上;World 在本机时为 null。 */
  pickPath(worldId: string, options: PathPickerOptions, language: Language): Promise<string | null> | null;
  icon(worldId: string): { bytes: Buffer; mime: string } | null;
  /** 别处的 World 的面板产物。 */
  webUiAssets(): readonly ExtensionWebUiAsset[];
  accept(ws: WebSocket, trusted: boolean): void;
  /** 远程端口开没开;改动写进部署配置。 */
  settings(): { enabled: boolean; port: number; host: string };
  setEnabled(enabled: boolean): void;
  /** 远程端口开始或停止监听时调用,`port` 为 null 表示停了。 */
  listening(port: number | null): void;
}

/**
 * 框架级 WebUI 契约。bot 专用的控制面由 WebUI 页(WebUI Page)提供。
 */
export interface WebUiSurface {
  /** 事件流(只读)。rangeAsync 与 range 结果相同，读历史时让出事件循环。 */
  store: EventStoreReader & { rangeAsync(q: EventRangeQuery): Promise<EventEnvelope[]> };
  /** persona/工作区绝对路径(工作区浏览) */
  memoryDir: string;
  /** data/目录绝对路径(runlog.jsonl / session-main.jsonl所在) */
  dataDir: string;
  /** bot 根目录。头像固定写入此目录的 avatar.png；未提供时不挂载头像写入面。 */
  botDir?: string;
  /** 按附件句柄取字节与 MIME;认不出或已不在时返回 null。未提供时 `/api/blob` 一律 404。 */
  blob?(handle: string): { bytes: Uint8Array; mime: string } | null;
  /**
   * WebUI 的默认语言:印在 `<html lang>` 上,也是没带语言的请求用的那种。缺省按进程读一次
   * 系统语言。每个请求可以经 `WEBUI_LANGUAGE_HEADER`(WebSocket 握手经
   * `WEBUI_LANGUAGE_QUERY`)带自己的语言,服务端给 WebUI 的文案按它取。
   */
  language?: Language;
  /**
   * 部署的默认配色方案 id。`theme.json` 还没有记录时用它；认不出的 id 由 WebUI 落到框架默认方案。
   */
  defaultScheme?: string;
  /**
   * 监听地址。缺省 `127.0.0.1`:WebUI 没有身份认证,默认不对局域网露面。
   * 要放到反向代理后面或有意让别的机器访问,才显式换成 `0.0.0.0`。
   */
  host?: string;
  /** 回环名与监听地址之外还接受的 Host 名；以它为 Origin 的写请求与 WebSocket 同样放行。 */
  allowedHosts?: readonly string[];
  /** 访问密码;缺省或空串时不要求登录。 */
  password?: string;
  /** 登录失败的回应延迟(毫秒);缺省见 FAILED_LOGIN_DELAY_MS,测试里调到 0。 */
  failedLoginDelayMs?: number;
  /** 主循环状态快照(token/截断/梦状态…有什么给什么) */
  getStatus(): Record<string, unknown>;
  /** 调试通道(可选;不挂载时 /ws/debug 拒绝连接) */
  debug?: WebAppDebugDeps;
  /** session观察(可选;不挂载时 /api/sessions 空、/ws/sessions 拒绝) */
  sessions?: WebAppSessionsDeps;
  /** 可清除的存储部分清单(可选;不挂载时 /api/storage 空),每项带装配层盖的归属。标签与回执按 `language`;key 不随语言变。 */
  storage?: (language: Language) => OwnedStoragePart[];
  /** 用量聚合(可选;不挂载时 /api/usage 空) */
  usage?: WebAppUsageDeps;
  /** 按 schema 声明的可调配置项(可选;不挂载时 /api/config 503) */
  config?: WebAppConfigDeps;
  /** 本机路径选择器。测试与嵌入环境可替换；缺省使用当前平台的原生对话框。 */
  pathPicker?: PathPicker;
  /** 已挂载 World 清单(可选;不挂载时 /api/worlds 空)。async:envPrompt可能异步。显示名与理由按 `language` */
  worlds?: (language: Language) => Promise<WebUiWorldInfo[]> | WebUiWorldInfo[];
  /** World 对 agent 的可见性开关(可选;不挂载时 /api/worlds/visibility 503) */
  worldVisibility?: WebAppWorldVisibilityDeps;
  /** World 激活开关(可选;不挂载时 /api/worlds/activation 503) */
  worldActivation?: WebAppWorldActivationDeps;
  /** 固定提示词源文件编辑。 */
  prompts?: WebAppPromptDeps;
  /** 工具 schema 的只读完整结构。 */
  toolSchemas?: WebAppToolSchemasDeps;
  /** 当前 session 的非破坏性前缀重载。 */
  sessionControl?: WebAppSessionControlDeps;
  /** 开场引导的一次性标记；缺席时 WebUI 不给引导。 */
  onboarding?: {
    /** 删除标记；已经删过时不报错。 */
    dismiss(): void;
  };

  /**
   * 可选的运行控制，未挂载时 /api/run/* 返回 503；暂停期间事件仍落库排队。
   * shutdown 按装配层顺序停止投递、IO、托管 LLM server 并落盘，各步有时间预算并返回结果；未提供时不显示关机键，进程退出由装配层决定。
   */
  run?: {
    pause(): void;
    resume(): void;
    isPaused(): boolean;
    /** 账里的步骤名与总结行按 `language`。 */
    shutdown?(language: Language): Promise<WebAppShutdownReport>;
    /**
     * 规范关机,退出前落下重启标志;启动器循环读到标志后重新拉起。没有启动器循环
     * (`supervised` 为 false)时它就是一次关机,页面上要说清楚。
     */
    restart?(language: Language): Promise<WebAppShutdownReport>;
    supervised?: boolean;
    /** 重启后是否以暂停态回来;重启回执据此说清楚。 */
    startsPaused?: boolean;
  };
  /** 扩展装卸(可选;不挂载时 /api/extensions* 503)。 */
  extensions?: WebAppExtensionDeps;
  /** Cortico Link(可选;不挂载时 /api/link* 503,`/link/v1` 拒绝连接)。 */
  link?: WebAppLinkDeps;
  /** 扩展市场(可选;不挂载时搜索结果不带官方索引,账号、投票与评论接口 503)。 */
  market?: WebAppMarketDeps;
  /**
   * WebUI 页的贡献来源(World 与 bot 各自的控制面)。装配层决定收什么;
   * WebApp 只负责聚合、校验与转交,不认识任何具体的一页。
   * 不挂载时 /api/webui/manifest 返回一份只有 framework 能力的空 manifest。
   */
  webUiPageSources?: () => WebUiPageSource[];
  /**
   * 有没有一个可用的端点。缺省不挂:「模型提供商」那一行不点灯。
   */
  providers?: ProviderHub;
  providersLamp?: (language: Language) => WebUiLamp;
  /**
   * 浏览器端构建产物目录(含 asset-manifest.json)。缺省取仓库的 `dist/web`。
   * 没构建过不是错误——WebUI 照常起,只是没有任何页扩展。
   */
  webDistDir?: string;
  /**
   * WebUI 页流的心跳间隔(毫秒),缺省 30 秒。
   * 反向代理的空闲超时比这短时要调小;测试里调到很小以便验证半开连接被清掉。
   */
  streamHeartbeatMs?: number;
  log: Logger;
}

/**
 * 服务端注入面。bot 专属的控制面**全部**走 WebUI 页(`webUiPageSources`),
 * 框架不再有任何具名扩展槽位。
 */
export type WebAppDeps = WebUiSurface;


const FILE_MAX_BYTES = 1024 * 1024; // 1MB

/** 主题记录的正文上限:三十多个 token 两份调色板,自定义方案再多也到不了这个量级。 */
const THEME_MAX_BYTES = '256kb';
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function revisionOf(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

function intParam(v: unknown): number | undefined {
  if (typeof v !== 'string' || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : undefined;
}

function strParam(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/** 展示时过滤 contextDelivery 为 archive-only 的记录，不修改存储。 */
function dropArchiveOnly(events: readonly EventEnvelope[]): EventEnvelope[] {
  return events.filter((event) => event.contextDelivery !== 'archive-only');
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/** GET 形式的面板调用把 args 编码成 query 里的 JSON 数组。 */
function parseQueryArgs(raw: unknown, t: ReturnType<typeof serverText>): { args: unknown[] } | { error: string } {
  if (typeof raw !== 'string' || raw.trim() === '') return { args: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: t.argsNotJson };
  }
  return Array.isArray(parsed) ? { args: parsed } : { error: t.argsNotArray };
}

const hasPort = (h: string): boolean => /:\d+$/.test(h);
const barePort = (h: string): string => h.replace(/:\d+$/, '');
const DEFAULT_PORTS: Record<string, string> = { 'http:': '80', 'https:': '443' };

/**
 * 按 Host 校验 Origin；缺失 Origin 时放行，null、非法或主机不匹配时拒绝。省掉的端口按 Origin 的协议补成默认端口再比:
 * `http://localhost` 是 80 端口上的页面，不是 `localhost:17788` 上的本 WebUI。
 */
function isForeignOrigin(origin: unknown, hostHeader: unknown, allowedHosts: readonly string[] = []): boolean {
  if (typeof origin !== 'string' || origin === '') return false;
  if (origin === 'null') return true; // 沙箱 iframe / file:// 一类,不是本 WebUI
  let originHost: string;
  let defaultPort: string;
  try {
    const url = new URL(origin);
    originHost = url.host;
    defaultPort = DEFAULT_PORTS[url.protocol] ?? '';
  } catch {
    return true;
  }
  // 反向代理改写 Host 时 Origin 与 Host 不同名；操作员点名的对外名字照样算本站。
  if (namesHost(allowedHosts, originHost)) return false;
  const host = typeof hostHeader === 'string' ? hostHeader : '';
  if (!originHost || !host) return true;
  const withPort = (h: string) => (hasPort(h) ? h : `${h}:${defaultPort}`).toLowerCase();
  return withPort(originHost) !== withPort(host);
}

/** 表里的名字可带端口也可不带；不带端口的匹配任意端口。比较不分大小写。 */
function namesHost(names: readonly string[], host: string): boolean {
  const full = host.toLowerCase();
  const bare = barePort(full);
  return names.some((name) => {
    const n = name.trim().toLowerCase();
    return n !== '' && (n === full || n === bare);
  });
}

/** 对端地址是不是本机回环(含 IPv4 映射的 IPv6 写法)。 */
function isLoopbackPeer(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/** 局域网里能连到本机的 IPv4 地址。 */
function lanAddresses(): string[] {
  return Object.values(networkInterfaces()).flatMap((list) => list ?? [])
    .filter((entry) => entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.'))
    .map((entry) => entry.address);
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/** 远程端口上不用凭据的几条:还没配对,或者要先确认对面是谁。App 的页面有自己的来源,照样放行。 */
const OPEN_LINK_ROUTES = new Set(['/api/link/info', '/api/link/pair', '/api/link/prove']);
/** 默认的 CSP:只限嵌框;个别响应(blob、图标)换成自己的。 */
const FRAME_ANCESTORS = "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* http://[::1]:*";
const WILDCARD_HOSTS = new Set(['0.0.0.0', '::', '[::]']);

/**
 * Host 头必须是回环名或显式绑定的地址。DNS rebinding 让外站页面的 Origin 与 Host 同名,
 * 同源闸门因此失效;这一关把请求钉在浏览器真正访问的名字上。绑到通配地址即操作员
 * 已选择对外露面,不校验。
 */
function isAllowedHost(hostHeader: unknown, listenHost: string, allowedHosts: readonly string[] = []): boolean {
  if (WILDCARD_HOSTS.has(listenHost)) return true;
  if (typeof hostHeader !== 'string' || hostHeader === '') return false;
  const name = barePort(hostHeader).toLowerCase();
  return LOOPBACK_HOSTS.has(name) || name === listenHost.toLowerCase() || name === `[${listenHost.toLowerCase()}]`
    || namesHost(allowedHosts, hostHeader);
}

/**
 * WebUI 页流式通道的 WS 路径:`/ws/providers/<page>/panels/<panel>`
 * (与 `panelStreamRoute` 同一形状;路径里的 `providers` 段是线协议形状,未随类型改名)。
 * 两段都是 `encodeURIComponent` 过的——
 * page id 必含冒号,在 URL 里是 `%3A`,所以这里必须解码回来再去注册表查。
 */
const STREAM_PATH_RE = /^\/ws\/providers\/([^/]+)\/panels\/([^/]+)$/;

function parseStreamPath(pathname: string): { pageId: string; panelId: string } | null {
  const m = STREAM_PATH_RE.exec(pathname);
  if (!m) return null;
  try {
    return { pageId: decodeURIComponent(m[1]), panelId: decodeURIComponent(m[2]) };
  } catch {
    return null; // 坏的百分号编码:当成不认识的路径
  }
}

/** WS 关闭时 reason 最多 123 字节(协议硬限),超了 ws 会直接抛。 */
function clipCloseReason(reason: string): string {
  let out = reason;
  while (Buffer.byteLength(out, 'utf8') > 123) out = out.slice(0, -1);
  return out;
}

function frameText(data: unknown): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return String(data);
}

/** 那一页还没注册 onMessage 时最多攒几帧(解析要 await,期间对端可能已经发帧)。 */
const STREAM_PREBUFFER = 64;

/** 心跳间隔。一拍没等到 pong 就判失联——最坏 2 拍发现半开连接。 */
const STREAM_HEARTBEAT_MS = 30_000;

/**
 * 把一条真 ws 连接包成协议里的 `WebUiStream` 交给那一页。
 *
 * 这层适配是**故意**的:协议里那个接口不认识 ws(它同时被浏览器端 import,
 * 而跑在子进程里的贡献方也要能实现它),所以宿主细节全压在这个函数里。
 * 三条约定在这里落实:
 *  - 连接已关时 `send` 静默丢弃,不抛(否则每次推送都要自己判活)
 *  - `onClose` 只触发一次,且对端关/出错/服务器 stop 三条路都到得了
 *    (那一页可能挂着定时器等这个回调来清理)
 *  - socket 出错时 `terminate()` 兜底,不留半死连接
 */
function toWebUiStream(ws: WebSocket, log: Logger, heartbeatMs: number): WebUiStream {
  const messageCbs: Array<(text: string) => void> = [];
  const closeCbs: Array<() => void> = [];
  const pending: string[] = [];
  let closed = false;
  let dropped = 0;

  const fireClose = (): void => {
    if (closed) return;
    closed = true;
    for (const cb of [...closeCbs]) {
      try { cb(); } catch (err) { log.error('provider 流 onClose 回调抛错', { error: String(err) }); }
    }
    closeCbs.length = 0;
  };

  ws.on('message', (data) => {
    const text = frameText(data);
    if (messageCbs.length === 0) {
      if (pending.length >= STREAM_PREBUFFER) {
        dropped += 1;
        if (dropped === 1) log.warn('provider 流未注册 onMessage,超额帧已丢弃');
        return;
      }
      pending.push(text);
      return;
    }
    for (const cb of [...messageCbs]) {
      try { cb(text); } catch (err) { log.error('provider 流 onMessage 回调抛错', { error: String(err) }); }
    }
  });
  ws.on('close', fireClose);
  ws.on('error', (err) => {
    log.warn('provider 流连接出错', { error: String(err) });
    try { ws.terminate(); } catch { /* ignore */ }
    fireClose();
  });

  /** 上一轮 ping 未收到 pong 时终止连接，触发关闭清理。 */
  let alive = true;
  ws.on('pong', () => { alive = true; });
  const beat = setInterval(() => {
    if (!alive) {
      log.warn('provider 流心跳失联,断开');
      try { ws.terminate(); } catch { /* ignore */ }
      return;
    }
    alive = false;
    try { ws.ping(); } catch { /* 连接正在关,下一拍自会收场 */ }
  }, heartbeatMs);
  closeCbs.push(() => clearInterval(beat));

  return {
    get open(): boolean {
      return !closed && ws.readyState === 1 /* OPEN */;
    },
    send(data: string): void {
      if (closed || ws.readyState !== 1) return; // 已关:静默丢弃
      try { ws.send(data); } catch (err) { log.warn('provider 流推送失败', { error: String(err) }); }
    },
    close(reason?: string): void {
      try {
        ws.close(1000, reason === undefined ? undefined : clipCloseReason(reason));
      } catch {
        try { ws.terminate(); } catch { /* ignore */ }
        fireClose();
      }
    },
    onMessage(cb: (text: string) => void): void {
      messageCbs.push(cb);
      if (messageCbs.length === 1 && pending.length) {
        const buffered = pending.splice(0, pending.length);
        for (const text of buffered) {
          try { cb(text); } catch (err) { log.error('provider 流 onMessage 回调抛错', { error: String(err) }); }
        }
      }
    },
    onClose(cb: () => void): void {
      // 注册晚于关闭时立刻补一次:那一页的清理不该因为竞态而丢
      if (closed) { try { cb(); } catch { /* ignore */ } return; }
      closeCbs.push(cb);
    },
  };
}


export class WebApp {
  /** 每个进程一个;WebUI 据此认出重启后回来的是新进程。 */
  private readonly bootId = randomUUID();
  private ready = false;
  /** 启动流程走完(World 挂好、Core 起来)后调用;之前 `/api/run/lifecycle` 的 `ready` 为 false。 */
  markReady(): void { this.ready = true; }
  private readonly deps: WebAppDeps;
  private readonly app: express.Express;
  private readonly listenHost: string;
  private readonly allowedHosts: readonly string[];
  private readonly auth: WebUiAuth;
  /** WebUI 页聚合。没挂 webUiPageSources 时它也在,只是永远收到空清单。 */
  private readonly webUiPages: WebUiPageRegistry;
  private readonly assets: WebUiAssets;
  private readonly webDistDir: string;
  /** 默认语言:印在 `<html lang>` 上,没带语言的请求也用它;部署配置改了随即跟上。 */
  private get language(): Language { return this.deps.language ?? systemLanguage(); }
  private server: Server | null = null;
  /** 给别的设备用的监听;没开时为 null。 */
  private remote: Server | null = null;
  private readonly remoteSockets = new Set<Socket>();
  /** 每台配对过的设备开着的 WebSocket;移除设备时关掉。 */
  private readonly deviceSockets = new Map<string, Set<WebSocket>>();
  private wss: WebSocketServer | null = null;
  /** /ws/debug 已连接客户端(广播目标) */
  private readonly debugClients = new Set<WebSocket>();
  /** /ws/sessions 已连接客户端(session统计广播;chat页轻量订阅用) */
  private readonly sessionClients = new Set<WebSocket>();

  constructor(deps: WebAppDeps) {
    this.deps = deps;
    this.listenHost = deps.host ?? '127.0.0.1';
    this.allowedHosts = deps.allowedHosts ?? [];
    this.auth = new WebUiAuth(deps.password ?? '', join(deps.dataDir, AUTH_KEY_FILE), deps.failedLoginDelayMs);
    this.webDistDir = deps.webDistDir ?? fileURLToPath(new URL('../../dist/web', import.meta.url));
    this.assets = new WebUiAssets(this.webDistDir, deps.log, () => this.extensionAssets());
    this.webUiPages = new WebUiPageRegistry({
      sources: () => deps.webUiPageSources?.() ?? [],
      capabilities: () => this.frameworkCapabilities(),
      assets: this.assets,
      log: deps.log,
    });
    this.app = this.buildApp();
    // 调试观察接缝:监听器只在构造时注册一次;之后所有帧广播给当前客户端集合
    const dbg = deps.debug;
    if (dbg) {
      dbg.onSessionAppend((message, index) => {
        this.debugBroadcast({ t: 'session.append', index, message });
        // status顺带推一份(不定时轮询,append即代表状态变化)
        this.debugBroadcast({ t: 'status', status: this.safeStatus() });
      });
      // reset 顺带带上合成开头与工具表现值:前缀重载/交接都走 reset,两者与新前缀同一代
      dbg.onSessionReset((messages) => this.debugBroadcast({
        t: 'session.reset',
        messages,
        head: dbg.sessionHead?.() ?? [],
        toolSchemas: dbg.toolSchemas(),
      }));
      dbg.onEvent((envelope) => this.debugBroadcast({ t: 'event', envelope }));
      dbg.onRunlog((entry) => this.debugBroadcast({ t: 'runlog', entry }));
      // 工具每次开始与结束都会变,单独成帧:status 帧要估算 token、扫描投递积压,不随它重算。
      dbg.onRunPhase?.((phase) => this.debugBroadcast({ t: 'phase', phase }));
    }
    // session统计变化→全量列表推送(列表小,每次LLM调用一帧,频率低)。
    // 同帧也走debug通道(chat调试台已连/ws/debug,免开第二条连接)。
    deps.sessions?.onChange(() => {
      this.sessionsBroadcast();
      this.debugBroadcast({ t: 'sessions', sessions: this.safeSessionList() });
    });
  }

  /** 经远程端口来的请求;那个端口上一律要 token 或登录。 */
  private isRemote(req: { socket: Socket }): boolean { return this.remoteSockets.has(req.socket); }

  /** 请求带的 token:`Authorization: Bearer`,或者 WebSocket 子协议里的 `token.<值>`(浏览器开 WebSocket 带不了请求头)。 */
  private tokenHolder(req: { headers: Record<string, unknown> }): { id: string } | null {
    const { link } = this.deps;
    if (!link) return null;
    const { authorization } = req.headers;
    const bearer = typeof authorization === 'string' && authorization.startsWith('Bearer ') ? authorization.slice('Bearer '.length).trim() : '';
    const protocols = req.headers['sec-websocket-protocol'];
    const inProtocol = typeof protocols === 'string'
      ? protocols.split(',').map((item) => item.trim()).find((item) => item.startsWith('token.'))?.slice('token.'.length) : undefined;
    const token = bearer || inProtocol;
    if (!token) return null;
    return link?.authorize(token) ?? (this.isLoginToken(token) ? { id: 'login' } : null);
  }

  /** 登录态也能当 token 用:本机的程序从 `localCredential()` 或启动器的消息里拿到它。 */
  isLoginToken(token: string): boolean { return this.auth.enabled && this.auth.verify(token); }

  /** 从本机来的连接;监听具体的网卡地址时,本机自己连过来的两端是同一个地址。 */
  private isLocalPeer(socket: Socket): boolean {
    return isLoopbackPeer(socket.remoteAddress) || (socket.remoteAddress !== undefined && socket.remoteAddress === socket.localAddress);
  }

  /** 已加载扩展的浏览器端产物,每次现取:进程启动后加载的 World 包会往里加。 */
  private extensionAssets(): readonly ExtensionWebUiAsset[] {
    return [...this.deps.extensions?.webUiAssets?.() ?? [], ...this.deps.link?.webUiAssets() ?? []];
  }

  /**
   * 框架级表面挂没挂。同时供 `/api/capabilities` 与 `/api/webui/manifest` 使用,
   * 两处必须是同一份事实。
   *
   * 这里**只有框架级表面**。各页自己的能力("有没有模型档位面板"这种)由
   * manifest 里有没有对应的页回答,不在中央留一份知识。
   */
  /**
   * 这个请求的界面语言:HTTP 看 `WEBUI_LANGUAGE_HEADER`,WebSocket 握手看 URL 里的
   * `WEBUI_LANGUAGE_QUERY`;缺席或不认识 = 默认语言。
   */
  private languageOf(req: { headers: Record<string, unknown>; url?: string }): Language {
    const header = req.headers[WEBUI_LANGUAGE_HEADER];
    if (isLanguage(header)) return header;
    let fromQuery: string | null = null;
    try {
      fromQuery = new URL(req.url ?? '', 'http://localhost').searchParams.get(WEBUI_LANGUAGE_QUERY);
    } catch { /* 坏 URL:当没带 */ }
    return isLanguage(fromQuery) ? fromQuery : this.language;
  }

  /** 报错的文案:LocalizedError 按这次请求的语言取。 */
  private errorText(err: unknown, req: Request): string {
    if (err instanceof LocalizedError) return err.describe(this.languageOf(req));
    return err instanceof Error ? err.message : String(err);
  }

  /** 部署的主题记录；文件读不成时记一条，按没有记录发给浏览器。 */
  private readTheme(dir: string): StoredTheme | null {
    const { state, error } = readDeploymentTheme(dir);
    if (error) this.deps.log.warn(`${THEME_FILE} 读不成`, { error });
    return state;
  }

  private frameworkCapabilities(): Record<string, boolean> {
    return {
      debug: !!this.deps.debug,
      sessions: !!this.deps.sessions,
      storage: (this.deps.storage?.(this.language) ?? []).length > 0,
      usage: !!this.deps.usage,
      config: !!this.deps.config,
      worlds: !!this.deps.worlds,
      worldVisibility: !!this.deps.worldVisibility,
      worldActivation: !!this.deps.worldActivation,
      prompts: !!this.deps.prompts,
      toolSchemas: !!this.deps.toolSchemas,
      sessionControl: !!this.deps.sessionControl,
      run: !!this.deps.run,
      shutdown: !!this.deps.run?.shutdown,
      restart: !!this.deps.run?.restart,
      supervised: this.deps.run?.supervised === true,
      extensions: !!this.deps.extensions,
      avatar: !!this.deps.botDir,
      auth: this.auth.enabled,
      link: !!this.deps.link,
    };
  }

  /** 关机和重启请求等待编排完成，并返回各步骤结果。 */
  private async respondPowerAction(
    res: Response,
    language: Language,
    action: ((language: Language) => Promise<WebAppShutdownReport>) | undefined,
    unavailable: string,
    logLine: string,
    trailer: string,
  ): Promise<void> {
    if (!action) { res.status(503).json({ error: unavailable }); return; }
    this.deps.log.warn(logLine);
    try {
      const report = await action(language);
      const skipped = report.steps.filter((s) => !s.ok);
      const localComplete = report.localComplete ?? skipped.length === 0;
      const externalChecks = report.externalChecks ?? [];
      const unverified = externalChecks.filter((check) => check.status !== 'verified-ended');
      const t = serverText(language);
      const localResult = !localComplete
        ? t.shutdownSkipped(skipped.length, skipped.map((s) => s.label))
        : t.shutdownComplete(report.steps.length);
      const externalResult = unverified.length > 0
        ? t.externalUnverified(unverified.map((check) =>
          t.externalItem(check.label, check.status, check.detail ?? '', check.manualAction ?? '')))
        : externalChecks.length > 0
          ? t.externalVerified
          : '';
      res.json({
        ok: report.complete,
        localComplete,
        complete: report.complete,
        steps: report.steps,
        externalChecks,
        result: t.powerReceipt(localResult, externalResult, trailer),
      });
    } catch (err) {
      this.deps.log.error('关机编排失败', { error: String(err) });
      if (!res.headersSent) res.status(500).json({ error: String(err) });
    }
  }

  /**
   * 把那一页的返回值按约定送回：内存字节走 `$binary`，大文件走 `$file`
   * 流式发送，其余按 JSON。语义不解释，形状归那一页。
   */
  private async sendInvokeResult(req: Request, res: Response, value: unknown): Promise<void> {
    const t = serverText(this.languageOf(req));
    if (isBinaryResult(value)) {
      const { mime, base64 } = value.$binary;
      res.setHeader('Content-Type', typeof mime === 'string' ? mime : 'application/octet-stream');
      res.send(Buffer.from(base64, 'base64'));
      return;
    }
    if (isFileResult(value)) {
      if (!isAbsolute(value.$file.path)) {
        res.status(500).json({ error: t.fileNotAbsolute });
        return;
      }
      await this.sendVerifiedFile(req, res, value.$file, t);
      return;
    }
    if (
      typeof value === 'object'
      && value !== null
      && Object.prototype.hasOwnProperty.call(value, '$file')
    ) {
      res.status(500).json({ error: t.fileInvalid });
      return;
    }
    res.json(value ?? null);
  }

  private async sendVerifiedFile(
    req: Request,
    res: Response,
    file: WebUiFileResult['$file'],
    t: ReturnType<typeof serverText>,
  ): Promise<void> {
    const handle = await openFile(file.path, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== file.bytes) {
        throw new Error(t.fileSizeMismatch);
      }

      const hash = createHash('sha256');
      const chunk = Buffer.allocUnsafe(Math.min(Math.max(file.bytes, 1), 64 * 1024));
      let offset = 0;
      while (offset < file.bytes) {
        const { bytesRead } = await handle.read(
          chunk,
          0,
          Math.min(chunk.byteLength, file.bytes - offset),
          offset,
        );
        if (bytesRead === 0) throw new Error(t.fileTruncated);
        hash.update(chunk.subarray(0, bytesRead));
        offset += bytesRead;
      }
      if (hash.digest('hex') !== file.sha256) {
        throw new Error(t.fileHashMismatch);
      }

      res.type(file.mime);
      res.setHeader('Content-Length', String(file.bytes));
      if (req.method === 'HEAD' || file.bytes === 0) {
        res.end();
        return;
      }

      // 显式 fd 让响应读取复用上面完成校验的同一次 open；路径不会被重新打开。
      await pipeline(createReadStream(file.path, {
        fd: handle.fd,
        autoClose: false,
        start: 0,
        end: file.bytes - 1,
      }), res);
    } finally {
      await handle.close();
    }
  }

  /** 请求用哪台配对过的设备的 token,头里的或登录页配对得来的 Cookie。 */
  private deviceOf(req: { headers: Record<string, unknown> }): string | null {
    const cookie = cookieValue(req.headers.cookie, SESSION_COOKIE);
    return this.tokenHolder(req)?.id ?? (cookie ? this.deps.link?.authorize(cookie)?.id : undefined) ?? null;
  }

  private trackDevice(id: string, ws: WebSocket): void {
    const sockets = this.deviceSockets.get(id) ?? new Set<WebSocket>();
    this.deviceSockets.set(id, sockets);
    sockets.add(ws);
    ws.once('close', () => sockets.delete(ws));
  }

  /**
   * 带有效 token 的、登录过的放行。都没有时:设了访问密码的部署和远程端口拒绝;其余只放行从本机来的。
   */
  private authorized(req: { headers: Record<string, unknown>; socket: Socket }): boolean {
    if (this.tokenHolder(req)) return true;
    const cookie = cookieValue(req.headers.cookie, SESSION_COOKIE);
    if (this.auth.enabled && this.auth.verify(cookie)) return true;
    if (cookie && this.deps.link?.authorize(cookie)) return true;
    return !this.auth.enabled && !this.isRemote(req) && this.isLocalPeer(req.socket);
  }

  /** 直连 HTTPS,或反向代理报告 X-Forwarded-Proto: https。 */
  private overHttps(req: Request): boolean {
    return req.secure || req.headers['x-forwarded-proto'] === 'https';
  }

  /** 本机的程序调接口要带的 token:设了访问密码时是一份登录态,没设时本机的请求不用凭据,为 null。 */
  localToken(): string | null { return this.auth.enabled ? this.auth.issue() : null; }

  /** HTTPS 下加 Secure;HttpOnly 使页面脚本读不到令牌。 */
  private sessionCookie(value: string, maxAgeSec: number, req: Request): string {
    const secure = this.overHttps(req);
    return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
  }

  private serveLogin(res: Response): void {
    const file = fileURLToPath(new URL('./public/login.html', import.meta.url));
    let html = readTextFile(file);
    html = html.replace('<html lang="zh-CN">', `<html lang="${languageTag(this.language)}">`);
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(html);
  }

  private safeSessionList(): SessionStats[] {
    try {
      return this.deps.sessions?.list() ?? [];
    } catch {
      return [];
    }
  }

  private sessionsBroadcast(): void {
    const src = this.deps.sessions;
    if (!src || this.sessionClients.size === 0) return;
    let raw: string;
    try {
      raw = JSON.stringify({ t: 'sessions', sessions: src.list() });
    } catch {
      return;
    }
    for (const ws of [...this.sessionClients]) {
      if (ws.readyState === 1 /* OPEN */) {
        try { ws.send(raw); } catch { this.sessionClients.delete(ws); }
      } else if (ws.readyState > 1) {
        this.sessionClients.delete(ws);
      }
    }
  }

  /** /ws/sessions 新连接:发全量列表,之后变化实时推 */
  private handleSessionsConnection(ws: WebSocket, language: Language): void {
    const src = this.deps.sessions;
    if (!src) {
      try { ws.send(JSON.stringify({ t: 'sys', text: serverText(language).sessionsUnavailable })); } catch { /* ignore */ }
      ws.close(1013, 'sessions deps not mounted');
      return;
    }
    this.sessionClients.add(ws);
    ws.on('close', () => this.sessionClients.delete(ws));
    ws.on('error', () => {
      this.sessionClients.delete(ws);
      try { ws.terminate(); } catch { /* ignore */ }
    });
    try {
      ws.send(JSON.stringify({ t: 'sessions', sessions: src.list() }));
    } catch (err) {
      this.deps.log.warn('sessions hello发送失败', { error: String(err) });
    }
  }

  /** 通道不可用时先发送错误帧，再关闭连接：no-surface 使用 1013，其余使用 1008。 */
  private handleWebUiPageStream(ws: WebSocket, pageId: string, panelId: string, language: Language): void {
    // 先包再解析:解析要 await,期间对端可能已经发帧,适配器会替那一页攒着
    const socket = toWebUiStream(ws, this.deps.log, this.deps.streamHeartbeatMs ?? STREAM_HEARTBEAT_MS);
    void this.webUiPages.resolveStream(pageId, panelId, language).then(
      (out) => {
        if (!out.ok) {
          this.closeStreamWith(
            ws,
            out.failure.message,
            out.failure.kind === 'no-surface' ? 1013 : 1008,
            out.failure.kind,
          );
          return;
        }
        try {
          out.open(socket);
        } catch (err) {
          // 那一页的 stream() 抛错只关这一条连接:一个面板炸了不该带走 WebUI
          this.deps.log.error(`provider 流式面抛错 ${pageId}/${panelId}`, { error: String(err) });
          this.closeStreamWith(ws, serverText(language).streamFailed(String(err)), 1011, 'stream error');
        }
      },
      (err) => {
        this.deps.log.error(`provider 流解析失败 ${pageId}/${panelId}`, { error: String(err) });
        this.closeStreamWith(ws, serverText(language).streamResolveFailed(String(err)), 1011, 'resolve error');
      },
    );
  }

  /** 发一帧说明再关。reason 走 ASCII 短句(帧里才是给人看的说明,reason 有 123 字节上限)。 */
  private closeStreamWith(ws: WebSocket, text: string, code: number, reason: string): void {
    try { ws.send(JSON.stringify({ t: 'sys', text })); } catch { /* ignore */ }
    try { ws.close(code, reason); } catch { try { ws.terminate(); } catch { /* ignore */ } }
  }

  private safeStatus(): Record<string, unknown> {
    try {
      return this.deps.getStatus() ?? {};
    } catch (err) {
      return { statusError: String(err) };
    }
  }

  private debugBroadcast(payload: unknown): void {
    if (this.debugClients.size === 0) return;
    const raw = JSON.stringify(payload);
    for (const ws of [...this.debugClients]) {
      if (ws.readyState === 1 /* OPEN */) {
        try { ws.send(raw); } catch { this.debugClients.delete(ws); }
      } else if (ws.readyState > 1) {
        this.debugClients.delete(ws);
      }
    }
  }

  /** /ws/debug 新连接:发hello全量快照,之后实时帧由构造时注册的监听器广播 */
  private handleDebugConnection(ws: WebSocket, language: Language): void {
    const dbg = this.deps.debug;
    if (!dbg) {
      try { ws.send(JSON.stringify({ t: 'sys', text: serverText(language).debugUnavailable })); } catch { /* ignore */ }
      ws.close(1013, 'debug deps not mounted');
      return;
    }
    this.debugClients.add(ws);
    ws.on('close', () => this.debugClients.delete(ws));
    ws.on('error', () => {
      this.debugClients.delete(ws);
      try { ws.terminate(); } catch { /* ignore */ }
    });
    try {
      ws.send(JSON.stringify({
        t: 'hello',
        session: dbg.sessionMessages(),
        head: dbg.sessionHead?.() ?? [],
        toolSchemas: dbg.toolSchemas(),
        status: this.safeStatus(),
        sessions: this.safeSessionList(),
      }));
    } catch (err) {
      this.deps.log.warn('调试hello发送失败', { error: String(err) });
    }
  }

  /**
   * 启动,返回实际监听端口。
   * 传 0 由 OS 分配;传固定端口时若已被占用则顺延到下一个空闲端口。
   */
  async start(port: number): Promise<number> {
    if (this.server) throw new Error('WebApp已在运行');
    // 客户端列了子协议时要选一个回去,选不带 token 的那个
    const wss = new WebSocketServer({ noServer: true, maxPayload: MESSAGE_LIMIT_BYTES, handleProtocols: (protocols) => (protocols.has('cortico') ? 'cortico' : false) });

    const attachUpgrade = (server: Server): void => {
      server.on('upgrade', (req, socket, head) => {
        let pathname = '';
        try {
          pathname = new URL(req.url ?? '', 'http://localhost').pathname;
        } catch { /* 保持空串 */ }
        // 框架自己的两条固定路径 + 通用 WebUI 页流式通道(路径带 page/panel 两段)
        const stream = parseStreamPath(pathname);
        const framework = pathname === '/ws/debug' || pathname === '/ws/sessions';
        const remote = this.isRemote(req);
        const holder = this.tokenHolder(req);
        const link = this.ready ? this.deps.link : undefined;
        const linkPath = pathname === LINK_PATH && link !== undefined;
        if (!framework && !stream && !linkPath) {
          socket.destroy();
          return;
        }
        // Link 的身份在它自己的握手里认;本机端口上还要过下面两关,别的网站的页面不能冒充本机的本体
        if (linkPath && remote) {
          wss.handleUpgrade(req, socket, head, (ws) => link.accept(ws, false));
          return;
        }
        if (!remote && !isAllowedHost(req.headers.host, this.listenHost, this.allowedHosts)) {
          this.deps.log.warn('拒绝 Host 不在白名单的 WebSocket 连接', {
            path: pathname, host: String(req.headers.host),
          });
          socket.destroy();
          return;
        }
        // 跨站页面开的 WS 不受同源策略限制,只能在 upgrade 这一关自己拦(见 isForeignOrigin)
        if (!holder && isForeignOrigin(req.headers.origin, req.headers.host, this.allowedHosts)) {
          this.deps.log.warn('拒绝跨站WebSocket连接', {
            path: pathname, origin: String(req.headers.origin),
          });
          socket.destroy();
          return;
        }
        if (linkPath) {
          wss.handleUpgrade(req, socket, head, (ws) => link.accept(ws, this.authorized(req)));
          return;
        }
        if (!this.authorized(req)) {
          this.deps.log.warn('拒绝未登录的 WebSocket 连接', { path: pathname });
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          const language = this.languageOf(req);
          const device = this.deviceOf(req);
          if (device) this.trackDevice(device, ws);
          if (stream) {
            this.handleWebUiPageStream(ws, stream.pageId, stream.panelId, language);
            return;
          }
          if (pathname === '/ws/debug') {
            this.handleDebugConnection(ws, language);
            return;
          }
          this.handleSessionsConnection(ws, language);
        });
      });
    };

    const listenOnce = async (candidate: number): Promise<Server> => {
      const server = createServer(this.app);
      attachUpgrade(server);
      try {
        await new Promise<void>((res, rej) => {
          server.once('error', rej);
          server.listen(candidate, this.listenHost, () => {
            server.removeListener('error', rej);
            res();
          });
        });
      } catch (err) {
        server.close();
        throw err;
      }
      return server;
    };

    // 固定端口被占时顺延;0 交给 OS 分配且只尝试一次。
    //
    // 固定端口最多尝试 5 个候选端口。
    // 候选不越过 65535:listen(65536) 抛的是非法端口,会盖住真正的监听错误。
    const maxAttempts = port === 0 ? 1 : Math.min(5, 65536 - port);
    let server: Server | null = null;
    let lastErr: unknown;
    for (let i = 0; i < maxAttempts; i++) {
      const candidate = port === 0 ? 0 : port + i;
      try {
        server = await listenOnce(candidate);
        if (i > 0) {
          // 端口顺延记录 warn，便于发现预期端口被其他实例占用。
          this.deps.log.warn(
            `端口 ${port} 被占用或不可监听，改用 ${candidate}。`,
          );
        }
        break;
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException)?.code;
        // EACCES 与 EADDRINUSE 一样只说明这个候选端口此刻不能监听,成因不论(Windows 的排除端口段、权限、安全策略);试下一个,候选用尽时抛最后一个错误。
        if ((code !== 'EADDRINUSE' && code !== 'EACCES') || port === 0) throw err;
      }
    }
    if (!server) {
      throw lastErr instanceof Error
        ? lastErr
        : new Error(`端口 ${port}–${port + maxAttempts - 1} 均不可用`);
    }

    this.server = server;
    this.wss = wss;
    this.openRemote = async () => {
      const { link } = this.deps;
      if (this.remote || !link) return;
      const { port: wanted, host } = link.settings();
      const remote = createServer(this.app);
      remote.on('connection', (socket) => {
        this.remoteSockets.add(socket);
        socket.once('close', () => this.remoteSockets.delete(socket));
      });
      attachUpgrade(remote);
      await new Promise<void>((done, fail) => {
        remote.once('error', fail);
        remote.listen(wanted, host, () => { remote.removeListener('error', fail); done(); });
      });
      this.remote = remote;
      const at = (remote.address() as AddressInfo).port;
      this.deps.log.info(`给其他设备用的端口已打开:${at}`);
      link.listening(at);
    };
    const actual = (server.address() as AddressInfo).port;
    this.deps.log.info(`web面板已启动 http://${this.listenHost}:${actual}/`);
    if (!LOOPBACK_HOSTS.has(this.listenHost) && this.listenHost !== '::1' && !this.auth.enabled) {
      this.deps.log.warn('WebUI 监听在非回环地址且没有设访问密码,能连到这个端口的人都能操作 bot', { host: this.listenHost });
    }
    return actual;
  }

  /** 打开远程端口;`start()` 之后才有。监听不了时抛错。 */
  private openRemote: () => Promise<void> = async () => { throw new Error('WebApp 还没有启动'); };

  private async closeRemote(): Promise<void> {
    const { remote } = this;
    if (!remote) return;
    this.remote = null;
    this.deps.link?.listening(null);
    // 升级成 WebSocket 的连接 closeAllConnections() 不管
    const closed = new Promise<void>((done) => remote.close(() => done()));
    for (const socket of this.remoteSockets) socket.destroy();
    await closed;
  }

  /** 配置里开着时打开远程端口;打不开只记日志,本机照常用。启动器在 bot 起来之后调。 */
  async startLink(): Promise<void> {
    if (!this.deps.link?.settings().enabled) return;
    await this.openRemote().catch((err: unknown) => this.deps.log.error('给其他设备用的端口没有打开', { err }));
  }

  /** 别的设备填得了的地址;远程端口没开时为空。 */
  private remoteAddresses(): string[] {
    const at = this.remote?.address() as AddressInfo | undefined;
    if (!at) return [];
    // 只监听回环地址时别的设备经反向代理来,地址只有架它的人知道
    return (WILDCARD_HOSTS.has(at.address) ? lanAddresses() : isLoopbackPeer(at.address) ? [] : [at.address]).map((address) => `${address.includes(':') ? `[${address}]` : address}:${at.port}`);
  }

  private linkState(): Record<string, unknown> {
    const { link } = this.deps;
    if (!link) return {};
    const { enabled, port } = link.settings();
    const at = this.remote ? (this.remote.address() as AddressInfo).port : null;
    return {
      enabled, port: at ?? port, listening: at !== null, addresses: this.remoteAddresses(), ...link.info(),
      // 没带 World、只开着 WebUI 的设备看它的 WebSocket
      hubs: link.hubs().map((hub) => ({ ...hub, connected: hub.connected || (this.deviceSockets.get(hub.id)?.size ?? 0) > 0 })),
      worlds: link.worlds(),
    };
  }

  /** 实际绑定的地址(未启动=null)。缺省 `127.0.0.1`,即局域网上没有这个端口。 */
  get boundAddress(): string | null {
    const addr = this.server?.address();
    return addr && typeof addr === 'object' ? addr.address : null;
  }

  async stop(): Promise<void> {
    const wss = this.wss;
    const server = this.server;
    this.wss = null;
    this.server = null;
    await this.closeRemote();
    if (wss) {
      for (const client of wss.clients) {
        try { client.terminate(); } catch { /* ignore */ }
      }
      await new Promise<void>((res) => wss.close(() => res()));
    }
    this.debugClients.clear();
    this.sessionClients.clear();
    if (server) {
      await new Promise<void>((res) => {
        server.close(() => res());
        server.closeAllConnections();
      });
    }
  }


  private buildApp(): express.Express {
    const app = express();
    app.disable('x-powered-by');

    // 只有本机的页面能把 WebUI 嵌进框里
    app.use((_req, res, next) => {
      res.setHeader('Content-Security-Policy', FRAME_ANCESTORS);
      next();
    });

    // 带 token 的请求与 OPEN_LINK_ROUTES 允许别的来源的页面;不带凭据,所以放行的来源不必点名
    app.use((req, res, next) => {
      const { origin } = req.headers;
      const open = this.isRemote(req) && OPEN_LINK_ROUTES.has(req.path);
      const preflight = req.method === 'OPTIONS' && req.headers['access-control-request-method'] !== undefined;
      if (origin === undefined || !this.deps.link || !(open || preflight || this.tokenHolder(req))) { next(); return; }
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (!preflight) { next(); return; }
      res.setHeader('Access-Control-Allow-Headers', `authorization, content-type, ${WEBUI_LANGUAGE_HEADER}`);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
      res.setHeader('Access-Control-Max-Age', '600');
      res.status(204).end();
    });

    app.use((req, res, next) => {
      if (this.isRemote(req) || isAllowedHost(req.headers.host, this.listenHost, this.allowedHosts)) {
        next();
        return;
      }
      this.deps.log.warn('拒绝 Host 不在白名单的请求', { path: req.path, host: String(req.headers.host) });
      res.status(421).json({ error: serverText(this.languageOf(req)).hostRejected });
    });

    // 写操作的同源闸门:WebUI 的每个 POST 都是真副作用(改配置、删存储、回滚人格),
    // 别的站点的页面能凭浏览器自动发这些请求,拦这一下就断了。读接口不设闸——
    // 跨站读本来就拿不到响应体(没有一个 CORS 头放开过)。
    app.use((req, res, next) => {
      if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
        next();
        return;
      }
      if ((this.isRemote(req) && OPEN_LINK_ROUTES.has(req.path)) || this.tokenHolder(req) || !isForeignOrigin(req.headers.origin, req.headers.host, this.allowedHosts)) {
        next();
        return;
      }
      this.deps.log.warn('拒绝跨站写请求', { path: req.path, origin: String(req.headers.origin) });
      res.status(403).json({ error: serverText(this.languageOf(req)).crossSiteRejected });
    });

    // Express 4 不接 handler 返回的 promise;async handler 的拒绝与同步异常一样记日志、回 500。
    const wrap = (h: (req: Request, res: Response) => void | Promise<void>) => (req: Request, res: Response) => {
      const fail = (err: unknown) => {
        this.deps.log.error(`API错误 ${req.path}`, { error: String(err) });
        if (!res.headersSent) res.status(500).json({ error: String(err) });
      };
      try {
        void Promise.resolve(h(req, res)).catch(fail);
      } catch (err) {
        fail(err);
      }
    };
    const linkRoute = (handler: (link: WebAppLinkDeps, req: Request, res: Response) => unknown) => wrap(async (req, res) => {
      const { link } = this.deps;
      if (!link) { res.status(503).json({ error: serverText(this.languageOf(req)).linkUnavailable }); return; }
      try {
        const out = await handler(link, req, res);
        if (!res.headersSent) res.json(out ?? { ok: true });
      } catch (err) {
        res.status(err instanceof LocalizedError ? err.status : 400).json({ error: this.errorText(err, req) });
      }
    });
    app.get('/api/link/info', linkRoute((link) => link.info()));
    app.post('/api/link/prove', express.json({ limit: '1kb' }), linkRoute((link, req) => {
      const { hub, nonce } = (req.body ?? {}) as { hub?: unknown; nonce?: unknown };
      return { proof: typeof hub === 'string' && typeof nonce === 'string' && nonce.length <= 64 ? link.prove(hub, nonce) : null };
    }));
    app.post('/api/link/pair', express.json({ limit: '4kb' }), linkRoute((link, req, res) => {
      const { code, app: from, device, cookie } = (req.body ?? {}) as { code?: unknown; app?: Partial<WebAppLinkHub['app']>; device?: unknown; cookie?: unknown };
      const field = (value: unknown): string => (typeof value === 'string' ? value.slice(0, 80) : '');
      const out = link.pair({ code: field(code), app: { id: field(from?.id), name: field(from?.name), version: field(from?.version) }, device: field(device) });
      if ('failed' in out) {
        this.deps.log.warn('配对没有成功', { from: req.socket.remoteAddress, reason: out.failed });
        res.status(out.failed === 'wait' ? 429 : 403).json({ error: out.failed });
        return;
      }
      // 登录页自己来配对时把 token 放进登录态,不交给页面脚本
      if (cookie === true) {
        res.setHeader('Set-Cookie', this.sessionCookie(out.token, SESSION_COOKIE_MAX_AGE_SEC, req));
        return;
      }
      const { id, name, version, link: spoken } = link.info();
      return { token: out.token, hub: out.hub, core: { id, name, version }, link: spoken };
    }));
    // 登录、登出与状态三条路由在闸前;其余路由连同各自的 body 解析都在闸后。
    app.get('/api/auth/status', wrap((req, res) => {
      const authenticated = this.authorized(req);
      res.json({ required: this.auth.enabled, authenticated, ...(!authenticated && !this.auth.enabled ? { pairing: true } : {}) });
    }));
    app.post('/api/auth/login', express.json(), (req: Request, res: Response) => {
      void (async () => {
        if (!this.auth.enabled) { res.json({ ok: true }); return; }
        if (!this.overHttps(req) && !isLoopbackPeer(req.socket.remoteAddress)) {
          this.deps.log.warn('登录请求从非回环对端经明文连接送来,密码与登录态 Cookie 可被途中截获;公网使用请放在终结 HTTPS 的反向代理后面', { from: req.socket.remoteAddress });
        }
        const candidate = (req.body as { password?: unknown } | undefined)?.password;
        if (typeof candidate !== 'string' || !(await this.auth.login(candidate))) {
          this.deps.log.warn('WebUI 登录失败', { from: req.socket.remoteAddress });
          res.status(401).json({ error: serverText(this.languageOf(req)).wrongPassword });
          return;
        }
        res.setHeader('Set-Cookie', this.sessionCookie(this.auth.issue(), SESSION_COOKIE_MAX_AGE_SEC, req));
        this.deps.log.info('WebUI 登录', { from: req.socket.remoteAddress });
        res.json({ ok: true });
      })().catch((err: unknown) => {
        if (!res.headersSent) res.status(500).json({ error: String(err) });
      });
    });
    app.post('/api/auth/logout', wrap((req, res) => {
      res.setHeader('Set-Cookie', this.sessionCookie('', 0, req));
      res.json({ ok: true });
    }));
    app.use((req, res, next) => {
      if (this.authorized(req)) { next(); return; }
      if (req.method === 'GET' && (req.path === '/' || req.path === '/index.html')) { this.serveLogin(res); return; }
      res.setHeader(WEBUI_AUTH_HEADER, 'required');
      res.status(401).json({ error: serverText(this.languageOf(req)).loginRequired });
    });

    app.get('/api/link', linkRoute(() => this.linkState()));
    app.post('/api/link/settings', express.json(), linkRoute(async (link, req) => {
      const { enabled } = req.body as { enabled?: unknown };
      if (typeof enabled !== 'boolean') throw new LocalizedError((language) => serverText(language).linkBadRequest);
      if (enabled) await this.openRemote();
      else { link.cancelCode(); await this.closeRemote(); }
      link.setEnabled(enabled);
      return this.linkState();
    }));
    app.post('/api/link/code', linkRoute((link) => {
      if (!this.remote) throw new LocalizedError((language) => serverText(language).linkClosed, 409);
      const { code, expiresAt } = link.createCode();
      const { id } = link.info();
      const addresses = this.remoteAddresses();
      const [first, ...others] = addresses;
      // 虚拟网卡的地址可能排在前面,哪个通只有扫码的那台知道
      const also = others.length ? `&also=${others.join(',')}` : '';
      return { code, expiresAt, addresses, uri: first ? `cortico-link://${first}?core=${id}&code=${code}${also}` : null };
    }));
    app.post('/api/link/hubs/:id/remove', linkRoute((link, req) => {
      const id = String(req.params.id);
      const removed = link.removeHub(id);
      for (const ws of this.deviceSockets.get(id) ?? []) ws.terminate();
      return removed;
    }));
    app.post('/api/link/worlds/:id/remove', linkRoute((link, req) => link.removeWorld(String(req.params.id))));
    app.get('/api/link/worlds/:id/icon', linkRoute((link, req, res) => {
      const icon = link.icon(String(req.params.id));
      if (!icon) { res.status(404).end(); return; }
      res.setHeader('Content-Security-Policy', 'sandbox');
      res.type(icon.mime).send(icon.bytes);
    }));

    const providerRoute = (handler: (hub: ProviderHub, req: Request) => unknown) => wrap(async (req, res) => {
      if (!this.deps.providers) { res.status(503).json({ error: serverText(this.languageOf(req)).providersUnavailable }); return; }
      try { res.json((await handler(this.deps.providers, req)) ?? { ok: true });
        if (req.method === 'POST' && /^\/api\/providers(?:$|\/[^/]+\/(save|delete|activate)$)/.test(req.path)) this.debugBroadcast({ t: 'status', status: this.safeStatus() });
      }
      catch (error) {
        res.status(error instanceof LocalizedError ? error.status : 400).json({ error: this.errorText(error, req) });
      }
    });
    const keyOf = (req: Request) => ({ secretValue: req.body.secretValue, moveSecret: req.body.moveSecret, copyFrom: req.body.copyFrom });
    app.get('/api/providers', providerRoute((hub, req) => hub.list(this.languageOf(req))));
    app.get('/api/provider-modules', providerRoute((hub, req) => hub.moduleList(this.languageOf(req))));
    app.post('/api/provider-modules/config', express.json(), providerRoute((hub, req) => hub.groups(req.body.name || 'draft', req.body.entry, this.languageOf(req))));
    app.post('/api/provider-modules/prices', express.json(), providerRoute((hub, req) => hub.defaultPrices(req.body.entry)));
    app.post('/api/provider-modules/preview', express.json(), providerRoute((hub, req) => hub.preview(req.body.name, req.body.entry, req.body.panel, req.body.method, req.body.args ?? [], this.languageOf(req), keyOf(req))));
    app.get('/api/providers/:name', providerRoute((hub, req) => hub.detail(String(req.params.name), this.languageOf(req))));
    app.post('/api/providers', express.json(), providerRoute((hub, req) => hub.save(null, req.body, this.languageOf(req))));
    app.post('/api/providers/:name/save', express.json(), providerRoute((hub, req) => hub.save(String(req.params.name), req.body, this.languageOf(req))));
    app.post('/api/providers/:name/delete', express.json(), providerRoute((hub, req) => hub.delete(String(req.params.name), req.body.expectedRevision)));
    app.post('/api/providers/:name/activate', providerRoute((hub, req) => hub.activate(String(req.params.name), this.languageOf(req))));
    // A body with `entry` probes the browser's draft instead of the saved connection.
    const draftOf = (req: Request) => (req.body && typeof req.body === 'object' && req.body.entry ? { entry: req.body.entry, ...keyOf(req) } : undefined);
    app.post('/api/providers/:name/test', express.json(), providerRoute((hub, req) => hub.action(String(req.params.name), 'test', this.languageOf(req), draftOf(req))));
    app.post('/api/providers/:name/models', express.json(), providerRoute((hub, req) => hub.action(String(req.params.name), 'models', this.languageOf(req), draftOf(req))));

    app.get('/api/status', wrap((_req, res) => {
      res.json({ ...this.safeStatus(), uptimeSec: Math.round(process.uptime()) });
    }));

    app.get('/api/framework/release', wrap(async (_req, res) => {
      res.json(await checkFrameworkRelease());
    }));

    app.get('/api/avatar', wrap((_req, res) => {
      const dir = this.deps.botDir;
      if (!dir) { res.status(404).end(); return; }
      const file = join(dir, AVATAR_FILE);
      if (!existsSync(file)) { res.status(404).end(); return; }
      res.setHeader('Cache-Control', 'no-store');
      res.type('png').send(readFileSync(file));
    }));

    // log: 按内容寻址,同一句柄的字节不变;mem: 是 Memory 里可改写的文件,每次回源。
    // sandbox 让 Persona 后端交回的可执行类型在新标签里打开也跑不了脚本。
    app.get('/api/blob', wrap((req, res) => {
      const handle = typeof req.query.handle === 'string' ? req.query.handle : '';
      const got = handle ? this.deps.blob?.(handle) : null;
      if (!got) { res.status(404).end(); return; }
      res.setHeader('Cache-Control', blobScheme(handle) === 'log' ? 'private, max-age=31536000, immutable' : 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', 'sandbox');
      res.type(got.mime).send(Buffer.from(got.bytes));
    }));

    app.post('/api/avatar', express.raw({ type: 'image/png', limit: AVATAR_MAX_BYTES }), wrap((req, res) => {
      const dir = this.deps.botDir;
      if (!dir) { res.status(503).json({ error: serverText(this.languageOf(req)).avatarUnavailable }); return; }
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length <= PNG_SIGNATURE.length || !body.subarray(0, 8).equals(PNG_SIGNATURE)) {
        res.status(400).json({ error: serverText(this.languageOf(req)).avatarNotPng });
        return;
      }
      replaceFile(join(dir, AVATAR_FILE), body);
      this.deps.log.warn('bot 头像已更新', { file: AVATAR_FILE });
      res.json({ ok: true, file: AVATAR_FILE });
    }));

    app.get('/api/theme', wrap((req, res) => {
      const dir = this.deps.botDir;
      if (!dir) { res.status(503).json({ error: serverText(this.languageOf(req)).themeUnavailable }); return; }
      res.json({ defaultScheme: this.deps.defaultScheme ?? '', theme: this.readTheme(dir) });
    }));

    app.post('/api/theme', express.json({ limit: THEME_MAX_BYTES }), wrap((req, res) => {
      const dir = this.deps.botDir;
      if (!dir) { res.status(503).json({ error: serverText(this.languageOf(req)).themeUnavailable }); return; }
      const theme = writeDeploymentTheme(dir, req.body);
      this.deps.log.info('WebUI 配色已更新', { scheme: theme.selectedId, mode: theme.mode });
      res.json({ ok: true, theme });
    }));

    const layoutProblemText = (problem: WorldLayoutReadProblem, t: ReturnType<typeof serverText>): string =>
      problem.kind === 'json' ? `${WORLD_LAYOUT_FILE}: ${problem.message}`
        : problem.kind === 'duplicate' ? t.worldLayoutDuplicate(problem.key)
          : problem.kind === 'missingGroup' ? t.worldLayoutMissingGroup(problem.token) : t.worldLayoutInvalid;

    app.get('/api/worlds/layout', wrap((req, res) => {
      const dir = this.deps.botDir;
      const t = serverText(this.languageOf(req));
      if (!dir) { res.status(503).json({ error: t.worldLayoutUnavailable }); return; }
      const read = readDeploymentWorldLayout(dir);
      if ('layout' in read) { res.json(read); return; }
      this.deps.log.warn(`${WORLD_LAYOUT_FILE} 读不成`, { problem: read.problem });
      res.status(500).json({ error: layoutProblemText(read.problem, t) });
    }));

    app.post('/api/worlds/layout', express.json(), wrap((req, res) => {
      const dir = this.deps.botDir;
      const t = serverText(this.languageOf(req));
      if (!dir) { res.status(503).json({ error: t.worldLayoutUnavailable }); return; }
      const written = writeDeploymentWorldLayout(dir, req.body);
      if ('layout' in written) res.json({ ok: true, layout: written.layout });
      else res.status(400).json({ error: layoutProblemText(written.problem, t) });
    }));

    // 能力清单只声明挂载情况，前端据此省略未挂载面板。
    app.get('/api/capabilities', wrap((_req, res) => {
      res.json({ capabilities: this.frameworkCapabilities() });
    }));

    // 事件流按 store.range 的 from/to 游标区间查询，默认最近 100 条，to 用于向前翻页。
    // 默认隐藏 archive-only，避免原始归档与投影重复展示；不修改原始归档，archive=1 可查看全部记录。
    app.get('/api/events', wrap(async (req, res) => {
      const q: EventRangeQuery = {};
      const from = intParam(req.query.from);
      if (from !== undefined) q.fromCursor = from;
      const to = intParam(req.query.to);
      if (to !== undefined) q.toCursor = to;
      const limit = clamp(intParam(req.query.limit) ?? 100, 1, 1000);
      const source = strParam(req.query.source);
      if (source) q.source = source;
      const withArchive = strParam(req.query.archive) === '1';
      // 只给 from 是追新:从区间头部取最早的 limit 条,hasMore 表示后面还有没返回的记录。
      if (from !== undefined && to === undefined) {
        const latest = this.deps.store.latestCursor();
        const all = await this.deps.store.rangeAsync({ ...q, toCursor: latest });
        const visible = withArchive ? all : dropArchiveOnly(all);
        res.json({ latest, events: visible.slice(0, limit), hasMore: visible.length > limit });
        return;
      }
      if (withArchive) {
        q.limit = limit;
        const events = await this.deps.store.rangeAsync(q);
        res.json({ latest: this.deps.store.latestCursor(), events });
        return;
      }
      // 过滤会吃掉配额,所以多取一截再截尾——否则"最近 100 条"实际只剩一半。
      q.limit = clamp(limit * 2, 1, 2000);
      const events = dropArchiveOnly(await this.deps.store.rangeAsync(q)).slice(-limit);
      res.json({ latest: this.deps.store.latestCursor(), events });
    }));

    // 运行日志:服务端按级别/区域/小类/轮次/关键词过滤,从文件尾部向前扫到够数为止。
    // run 缺省为当前 run;文件不存在→[]。
    app.get('/api/log', wrap((req, res) => {
      const limit = clamp(intParam(req.query.limit) ?? 200, 1, 2000);
      const runId = strParam(req.query.run) ?? this.deps.debug?.runId?.();
      if (!runId) { res.json([]); return; }
      const pred = logPredicate({
        level: strParam(req.query.level), area: strParam(req.query.area), event: strParam(req.query.event),
        grep: strParam(req.query.grep), since: strParam(req.query.since), round: intParam(req.query.round), call: strParam(req.query.call),
      });
      res.json(readTailRecordsWhere(join(this.deps.dataDir, 'runs', runId, 'log.jsonl'), limit, pred));
    }));

    // 诊断包:一次导出把排查一场跑要看的记录收进一个 JSON。缺席的接缝那一段为空。
    app.get('/api/diagnostics', wrap(async (req, res) => {
      const dbg = this.deps.debug;
      const language = this.languageOf(req);
      const owners = new Map(this.deps.toolSchemas?.list(language).map((t) => [t.name, t.owner] as const));
      res.json(buildDiagnostics({
        dataDir: this.deps.dataDir,
        runId: dbg?.runId?.() ?? null,
        exportedAt: new Date(),
        status: this.deps.getStatus(),
        session: dbg ? { messages: dbg.sessionMessages(), head: dbg.sessionHead?.() ?? [] } : null,
        sessions: this.deps.sessions?.list() ?? [],
        toolSchemas: (dbg?.toolSchemas() ?? []).map((t) => ({ ...t, owner: owners.get(t.name) })),
        events: this.deps.store.range({ limit: DIAGNOSTICS_TAIL }),
        latestCursor: this.deps.store.latestCursor(),
        worlds: (await this.deps.worlds?.(language)) ?? [],
        usage: (await this.deps.usage?.aggregate({ bucket: 'day' })) ?? null,
        endpoint: dbg?.activeEndpoint?.() ?? null,
      }));
    }));

    app.get('/api/runs', wrap((_req, res) => {
      res.json({ current: this.deps.debug?.runId?.() ?? null, runs: readRunsIndex(join(this.deps.dataDir, 'runs', 'index.jsonl')) });
    }));

    app.get('/api/sessions', wrap((_req, res) => {
      const src = this.deps.sessions;
      res.json({ sessions: src ? src.list() : [] });
    }));

    // 某个session的当前消息流(fork含继承的主session前缀,可能较大)
    app.get('/api/sessions/messages', wrap((req, res) => {
      const src = this.deps.sessions;
      const t = serverText(this.languageOf(req));
      if (!src) { res.status(503).json({ error: t.sessionsUnavailable }); return; }
      const id = strParam(req.query.id);
      if (!id) { res.status(400).json({ error: t.missingField('id') }); return; }
      const messages = src.messages(id);
      if (messages === null) { res.status(404).json({ error: t.noSession(id) }); return; }
      res.json({ id, messages, estTokens: estimateMessagesTokens(messages) });
    }));

    app.get('/api/storage', wrap((req, res) => {
      const language = this.languageOf(req);
      const parts = (this.deps.storage?.(language) ?? []).map((p) => {
        let stat = '';
        try { stat = p.stat(); } catch (err) { stat = serverText(language).statFailed(String(err)); }
        return {
          key: p.key, label: p.label, kind: p.kind, owner: p.owner,
          location: p.location, danger: !!p.danger, note: p.note, stat,
        };
      });
      res.json({ parts });
    }));

    // 清除某个存储部分(运维动作;POST,owner 与 key 走 query 免 body 解析)。不同归属可以同 key:省略 owner 时 key 须唯一。
    app.post('/api/storage/clear', (req: Request, res: Response) => {
      void (async () => {
        const language = this.languageOf(req);
        const key = strParam(req.query.key);
        if (!key) { res.status(400).json({ error: serverText(language).missingField('key') }); return; }
        const owner = strParam(req.query.owner);
        const matches = (this.deps.storage?.(language) ?? []).filter((p) => p.key === key && (!owner || p.owner === owner));
        const part = matches[0];
        if (!part) { res.status(404).json({ error: serverText(language).noStoragePart(owner ? `${owner} ${key}` : key) }); return; }
        if (matches.length > 1) { res.status(409).json({ error: serverText(language).ambiguousStoragePart(key, matches.map((p) => p.owner)) }); return; }
        try {
          const result = await part.clear();
          this.deps.log.warn(`存储部分已清除: ${part.owner} ${key}`, { result });
          res.json({ ok: true, result });
        } catch (err) {
          this.deps.log.error(`存储清除失败: ${part.owner} ${key}`, { error: String(err) });
          res.status(500).json({ error: String(err) });
        }
      })();
    });

    // 一键清空:按order升序清除全部存储部分(session最后);逐项结果返回
    app.post('/api/storage/clear-all', (req: Request, res: Response) => {
      void (async () => {
        const language = this.languageOf(req);
        const parts = [...(this.deps.storage?.(language) ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        if (!parts.length) { res.status(404).json({ error: serverText(language).noStorageParts }); return; }
        const results: Array<{ owner: string; key: string; ok: boolean; result: string }> = [];
        for (const part of parts) {
          try {
            results.push({ owner: part.owner, key: part.key, ok: true, result: String(await part.clear()) });
          } catch (err) {
            results.push({ owner: part.owner, key: part.key, ok: false, result: String(err) });
          }
        }
        this.deps.log.warn('存储已一键清空', { results });
        res.json({ ok: results.every((r) => r.ok), results });
      })();
    });

    // 开场引导只出现一次:WebUI 在操作员开口或按下那颗按钮时销掉标记。
    app.post('/api/onboarding/dismiss', wrap((req, res) => {
      const src = this.deps.onboarding;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).onboardingUnavailable }); return; }
      src.dismiss();
      res.json({ ok: true });
    }));

    // 暂停/继续:暂停=事件照常落库排队但不投递唤醒;继续=积压一次性投递
    app.post('/api/run/pause', wrap((req, res) => {
      const run = this.deps.run;
      if (!run) { res.status(503).json({ error: serverText(this.languageOf(req)).runUnavailable }); return; }
      run.pause();
      this.deps.log.warn('运行已暂停(人工操作)');
      this.debugBroadcast({ t: 'status', status: this.safeStatus() });
      res.json({ ok: true, paused: true, result: serverText(this.languageOf(req)).paused });
    }));

    app.post('/api/run/resume', wrap((req, res) => {
      const run = this.deps.run;
      if (!run) { res.status(503).json({ error: serverText(this.languageOf(req)).runUnavailable }); return; }
      run.resume();
      this.deps.log.warn('运行已继续(人工操作)');
      this.debugBroadcast({ t: 'status', status: this.safeStatus() });
      res.json({ ok: true, paused: false, result: serverText(this.languageOf(req)).resumed });
    }));

    /** 将关机请求转交装配层，等待完成后返回各步骤结果。 */
    app.post('/api/run/shutdown', (req: Request, res: Response) => {
      const language = this.languageOf(req);
      const text = serverText(language);
      void this.respondPowerAction(
        res, language, this.deps.run?.shutdown, text.shutdownUnavailable, '收到关机请求(人工操作)', text.exitShutdown,
      );
    });

    // 重启 = 落下重启标志 + 规范关机。有没有启动器循环把它拉起来、回来时投递是不是暂停的,回执里说明。
    app.post('/api/run/restart', (req: Request, res: Response) => {
      const supervised = this.deps.run?.supervised === true;
      const language = this.languageOf(req);
      const text = serverText(language);
      void this.respondPowerAction(
        res, language, this.deps.run?.restart, text.restartUnavailable, '收到重启请求(人工操作)',
        !supervised ? text.exitUnsupervised
          : this.deps.run?.startsPaused ? text.exitSupervisedPaused
          : text.exitSupervised,
      );
    });

    // 已挂载 World 清单(前端"World"层的卡片数据源)
    app.get('/api/worlds', (req: Request, res: Response) => {
      void (async () => {
        try {
          const src = this.deps.worlds;
          const worlds = src ? await src(this.languageOf(req)) : [];
          res.json({ worlds });
        } catch (err) {
          this.deps.log.error('API错误 /api/worlds', { error: String(err) });
          if (!res.headersSent) res.status(500).json({ error: String(err) });
        }
      })();
    });

    // 可见性开关仅撤下 agent 表面； World 继续运行，前缀段与工具在重载后更新。
    app.post('/api/worlds/visibility', express.json(), wrap((req, res) => {
      const src = this.deps.worldVisibility;
      const t = serverText(this.languageOf(req));
      if (!src) { res.status(503).json({ error: t.worldVisibilityUnavailable }); return; }
      const body = (req.body ?? {}) as { id?: unknown; visible?: unknown };
      const id = typeof body.id === 'string' ? body.id : '';
      if (!id) { res.status(400).json({ error: t.missingField('World id') }); return; }
      if (typeof body.visible !== 'boolean') { res.status(400).json({ error: t.notBoolean('visible') }); return; }
      try {
        const result = src.set(id, body.visible, this.languageOf(req));
        res.json({ ok: true, result, ...src.state() });
      } catch (err) {
        res.status(400).json({ error: this.errorText(err, req) });
      }
    }));

    // World 激活 / 停用:写回 config.json 的 worlds.<id>.enabled 并立即挂载或撤出,不重启进程。
    // 激活独立于可见性;未激活 World 不在当前 core 里。
    app.post('/api/worlds/activation', express.json(), wrap(async (req, res) => {
      const src = this.deps.worldActivation;
      const t = serverText(this.languageOf(req));
      if (!src) { res.status(503).json({ error: t.worldActivationUnavailable }); return; }
      const body = (req.body ?? {}) as { id?: unknown; enabled?: unknown };
      const id = typeof body.id === 'string' ? body.id : '';
      if (!id) { res.status(400).json({ error: t.missingField('World id') }); return; }
      if (typeof body.enabled !== 'boolean') { res.status(400).json({ error: t.notBoolean('enabled') }); return; }
      try {
        const result = await src.set(id, body.enabled, this.languageOf(req));
        this.deps.log.warn('World 激活状态已改', { id, enabled: body.enabled });
        res.json({ ok: true, result });
      } catch (err) {
        res.status(400).json({ error: this.errorText(err, req) });
      }
    }));

    // World 重启:停下当前实例、按定义重建、重新启动。构造时读走的参数(端口、地址、路径)由此生效。
    app.post('/api/worlds/restart', express.json(), wrap(async (req, res) => {
      const src = this.deps.worldActivation;
      const t = serverText(this.languageOf(req));
      if (!src) { res.status(503).json({ error: t.worldRestartUnavailable }); return; }
      const body = (req.body ?? {}) as { id?: unknown };
      const id = typeof body.id === 'string' ? body.id : '';
      if (!id) { res.status(400).json({ error: t.missingField('World id') }); return; }
      try {
        const result = await src.restart(id, this.languageOf(req));
        this.deps.log.warn('World 已重启', { id });
        res.json({ ok: true, result });
      } catch (err) {
        res.status(400).json({ error: this.errorText(err, req) });
      }
    }));

    // deployment 是数据目录的摘要:同一端口换成了别的部署时,等重启的页面不会把它当成自己。
    app.get('/api/run/lifecycle', wrap((_req, res) => {
      res.json({ deployment: createHash('sha256').update(this.deps.dataDir).digest('hex'), bootId: this.bootId, ready: this.ready });
    }));

    // 扩展:磁盘上的包对照启动时的加载结果。装卸只改磁盘,加载要重启进程。
    app.get('/api/extensions', wrap((req, res) => {
      const src = this.deps.extensions;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).extensionsUnavailable }); return; }
      const language = this.languageOf(req);
      const listed = src.list(language);
      const market = this.deps.market;
      if (!market) { res.json(listed); return; }
      res.json({ ...listed, extensions: listed.extensions.map((item) => {
        const blocked = market.blocked(item.name, language);
        return blocked ? { ...item, blocked } : item;
      }) });
    }));

    app.get('/api/extensions/updates', wrap(async (req, res) => {
      const src = this.deps.extensions;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).extensionsUnavailable }); return; }
      res.json(await src.updates(this.languageOf(req)));
    }));

    app.get('/api/extensions/search', wrap(async (req, res) => {
      const src = this.deps.extensions;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).extensionsUnavailable }); return; }
      const kind = strParam(req.query.kind);
      if (kind !== undefined && kind !== 'world' && kind !== 'provider' && kind !== 'bot') {
        res.status(400).json({ error: serverText(this.languageOf(req)).badKind(kind) });
        return;
      }
      try {
        const market = this.deps.market;
        const result = market
          ? await market.list(kind ?? 'world', () => src.search(kind), new Set(src.installedNames?.() ?? []), this.languageOf(req))
          : { hits: await src.search(kind), npm: true };
        res.json({ ...result, partial: result.npm ? src.searchPartial?.(kind) ?? false : false, registry: await src.npmRegistry?.() });
      } catch (err) {
        res.status(502).json({ error: serverText(this.languageOf(req)).npmSearchFailed(this.errorText(err, req)) });
      }
    }));

    // 扩展用的 npm 源,内部路由;请求与回应的形状见 docs/extensions.md。
    const registryState = async (src: WebAppExtensionDeps, req: Request) => {
      try {
        return { configured: src.configuredRegistry!(), registry: await src.npmRegistry!() };
      } catch (err) {
        return { configured: src.configuredRegistry!(), registryError: this.errorText(err, req) };
      }
    };
    app.get('/api/extensions/registry', wrap(async (req, res) => {
      const src = this.deps.extensions;
      if (!src?.configuredRegistry || !src.npmRegistry) { res.status(503).json({ error: serverText(this.languageOf(req)).extensionsUnavailable }); return; }
      res.json(await registryState(src, req));
    }));
    app.post('/api/extensions/registry', express.json(), wrap(async (req, res) => {
      const src = this.deps.extensions;
      if (!src?.setRegistry || !src.configuredRegistry || !src.npmRegistry) { res.status(503).json({ error: serverText(this.languageOf(req)).extensionsUnavailable }); return; }
      const registry = (req.body as { registry?: unknown } | undefined)?.registry;
      if (typeof registry !== 'string') { res.status(400).json({ error: serverText(this.languageOf(req)).notString('registry') }); return; }
      try {
        src.setRegistry(registry);
      } catch (err) {
        res.status(err instanceof LocalizedError ? err.status : 500).json({ error: this.errorText(err, req) });
        return;
      }
      this.deps.log.warn('扩展的 npm 源已改', { registry });
      res.json(await registryState(src, req));
    }));

    app.get('/api/extensions/package', wrap(async (req, res) => {
      const src = this.deps.extensions;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).extensionsUnavailable }); return; }
      const name = strParam(req.query.name)?.trim();
      if (!name) { res.status(400).json({ error: serverText(this.languageOf(req)).missingPackage }); return; }
      try {
        const language = this.languageOf(req);
        const detail = src.packageInfo(name, strParam(req.query.version)?.trim() || undefined, language);
        res.json(this.deps.market ? await this.deps.market.mergePackage(name, detail, language) : await detail);
      } catch (err) {
        // 请求本身不合法的报错带 400,其余当成 registry 那一头的问题
        res.status(err instanceof LocalizedError ? err.status : 502).json({ error: this.errorText(err, req) });
      }
    }));

    // 图标只经 <img> 显示;SVG 另加 CSP,单独打开时也不执行脚本、不取外部资源。
    app.get('/api/extensions/icon', wrap((req, res) => {
      const src = this.deps.extensions;
      if (!src?.icon) { res.status(503).json({ error: serverText(this.languageOf(req)).extensionsUnavailable }); return; }
      const name = strParam(req.query.name)?.trim();
      if (!name) { res.status(400).json({ error: serverText(this.languageOf(req)).missingPackage }); return; }
      const icon = src.icon(name);
      if (!icon) { res.status(404).end(); return; }
      sendImage(res, icon, 'no-cache');
    }));

    app.post('/api/extensions/check', express.json(), wrap(async (req, res) => {
      const src = this.deps.extensions;
      if (!src?.check) { res.status(503).json({ error: serverText(this.languageOf(req)).extensionCheckUnavailable }); return; }
      const body = (req.body ?? {}) as { target?: { name?: unknown; version?: unknown; path?: unknown }; kind?: unknown };
      const target: ExtensionInstallTarget | null = typeof body.target?.path === 'string' && body.target.path.trim()
        ? { path: body.target.path }
        : typeof body.target?.name === 'string' && body.target.name.trim()
          ? { name: body.target.name, ...(typeof body.target.version === 'string' && body.target.version.trim() ? { version: body.target.version } : {}) }
          : null;
      const kind = body.kind;
      if (!target) { res.status(400).json({ error: serverText(this.languageOf(req)).missingPackageOrPath }); return; }
      if (kind !== undefined && kind !== 'world' && kind !== 'provider' && kind !== 'bot') { res.status(400).json({ error: serverText(this.languageOf(req)).badKind(String(kind)) }); return; }
      try {
        const language = this.languageOf(req);
        const checked = await src.check(target, kind, language);
        // 风险按包名查,本机目录装的也查;市场数据读不到时不带,页面照常放行
        const risk = await this.deps.market?.risk(checked.name, language);
        res.json({ ...checked, ...(risk ? { risk } : {}) });
      } catch (err) {
        res.status(400).json({ error: this.errorText(err, req) });
      }
    }));

    app.post('/api/extensions/install', express.json(), wrap(async (req, res) => {
      const src = this.deps.extensions;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).extensionsUnavailable }); return; }
      const body = (req.body ?? {}) as { name?: unknown; version?: unknown; path?: unknown };
      const target: ExtensionInstallTarget | null = typeof body.path === 'string' && body.path.trim()
        ? { path: body.path }
        : typeof body.name === 'string' && body.name.trim()
          ? { name: body.name, ...(typeof body.version === 'string' && body.version.trim() ? { version: body.version } : {}) }
          : null;
      if (!target) { res.status(400).json({ error: serverText(this.languageOf(req)).missingPackageOrPath }); return; }
      try {
        const { output, restartRequired } = await src.install(target, this.languageOf(req));
        this.deps.log.warn(restartRequired ? '扩展已安装(重启后加载)' : '扩展已安装并加载', { target });
        res.json({ ok: true, result: output, restartRequired });
      } catch (err) {
        const error = this.errorText(err, req);
        this.deps.log.error('扩展安装失败', { target, error });
        res.status(err instanceof LocalizedError ? err.status : 400).json({ error });
      }
    }));

    app.post('/api/extensions/uninstall', express.json(), wrap(async (req, res) => {
      const src = this.deps.extensions;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).extensionsUnavailable }); return; }
      const body = (req.body ?? {}) as { name?: unknown };
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) { res.status(400).json({ error: serverText(this.languageOf(req)).missingPackage }); return; }
      try {
        const result = await src.uninstall(name, this.languageOf(req));
        this.deps.log.warn('扩展已卸载', { name });
        res.json({ ok: true, result, restartRequired: false });
      } catch (err) {
        const error = this.errorText(err, req);
        this.deps.log.error('扩展卸载失败', { name, error });
        res.status(err instanceof LocalizedError ? err.status : 400).json({ error });
      }
    }));

    // 扩展市场的索引源、GitHub 账号、投票与评论,内部路由;形状见 docs/extensions.md。
    // LocalizedError 带自己的状态码,其余当成 GitHub 那一头的问题。
    const marketRoute = (handler: (market: WebAppMarketDeps, req: Request) => Promise<unknown> | unknown) => wrap(async (req, res) => {
      const market = this.deps.market;
      if (!market) { res.status(503).json({ error: serverText(this.languageOf(req)).marketUnavailable }); return; }
      try {
        res.json(await handler(market, req));
      } catch (err) {
        res.status(err instanceof LocalizedError ? err.status : 502).json({ error: this.errorText(err, req) });
      }
    });
    app.get('/api/extensions/feed', marketRoute((market, req) => market.feed(this.languageOf(req))));
    // 媒体按内容哈希命名,地址不变内容就不变,浏览器可以一直缓存
    app.get('/api/extensions/market-file', wrap(async (req, res) => {
      const market = this.deps.market;
      if (!market) { res.status(503).json({ error: serverText(this.languageOf(req)).extensionsUnavailable }); return; }
      try {
        const found = await market.file(strParam(req.query.path) ?? '');
        if (!found) { res.status(404).end(); return; }
        sendImage(res, found, 'public, max-age=31536000, immutable');
      } catch (err) {
        res.status(err instanceof LocalizedError ? err.status : 502).json({ error: this.errorText(err, req) });
      }
    }));
    app.get('/api/extensions/index-base', marketRoute((market) => market.indexBase()));
    app.post('/api/extensions/index-base', express.json(), marketRoute((market, req) => {
      const indexBase = (req.body as { indexBase?: unknown } | undefined)?.indexBase;
      if (typeof indexBase !== 'string') throw new LocalizedError((l) => serverText(l).notString('indexBase'), 400);
      const result = market.setIndexBase(indexBase);
      this.deps.log.warn('扩展市场的索引源已改', { indexBase: result.base });
      return result;
    }));
    app.get('/api/extensions/github', marketRoute((market) => market.account()));
    app.post('/api/extensions/github/login', marketRoute((market) => market.login()));
    app.post('/api/extensions/github/logout', marketRoute((market) => { market.logout(); return { ok: true }; }));
    app.post('/api/extensions/vote', express.json(), marketRoute((market, req) => {
      const body = (req.body ?? {}) as { name?: unknown; vote?: unknown };
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) throw new LocalizedError((l) => serverText(l).missingPackage, 400);
      if (body.vote !== 'up' && body.vote !== 'down' && body.vote !== null) throw new LocalizedError((l) => serverText(l).badVote(String(body.vote)), 400);
      return market.vote(name, body.vote);
    }));
    app.get('/api/extensions/comments', marketRoute((market, req) => {
      const name = strParam(req.query.name)?.trim();
      if (!name) throw new LocalizedError((l) => serverText(l).missingPackage, 400);
      return market.comments(name, strParam(req.query.cursor) || undefined);
    }));
    app.post('/api/extensions/comments', express.json(), marketRoute((market, req) => {
      const body = (req.body ?? {}) as { name?: unknown; body?: unknown; replyTo?: unknown };
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) throw new LocalizedError((l) => serverText(l).missingPackage, 400);
      if (typeof body.body !== 'string') throw new LocalizedError((l) => serverText(l).notString('body'), 400);
      if (!body.body.trim()) throw new LocalizedError((l) => serverText(l).missingField('body'), 400);
      if (body.replyTo !== undefined && typeof body.replyTo !== 'string') throw new LocalizedError((l) => serverText(l).notString('replyTo'), 400);
      return market.comment(name, body.body, body.replyTo);
    }));

    app.get('/api/prompts', wrap(async (req, res) => {
      const src = this.deps.prompts;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).promptsUnavailable }); return; }
      res.json({ prompts: await src.list(this.languageOf(req)) });
    }));

    /** 整条前缀的分段视图。现拼,不依赖活 session(见 WebAppPromptDeps.prefix)。 */
    app.get('/api/prompts/prefix', wrap(async (req, res) => {
      const src = this.deps.prompts;
      if (!src?.prefix) { res.status(503).json({ error: serverText(this.languageOf(req)).prefixPreviewUnavailable }); return; }
      res.json({ segments: await src.prefix() });
    }));

    app.post('/api/prompts', express.json({ limit: '2mb' }), (req: Request, res: Response) => {
      const src = this.deps.prompts;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).promptsUnavailable }); return; }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const key = typeof body.key === 'string' ? body.key.trim() : '';
      if (!key) { res.status(400).json({ error: serverText(this.languageOf(req)).missingField('key') }); return; }
      if (typeof body.content !== 'string') { res.status(400).json({ error: serverText(this.languageOf(req)).notString('content') }); return; }
      if (Buffer.byteLength(body.content, 'utf8') > FILE_MAX_BYTES) {
        res.status(413).json({ error: serverText(this.languageOf(req)).promptTooLarge });
        return;
      }
      try {
        const result = src.write(
          key,
          body.content,
          typeof body.baseRevision === 'string' ? body.baseRevision : undefined,
          this.languageOf(req),
        );
        this.deps.log.warn('固定提示词已编辑(人工)', { key });
        res.json({ ok: true, result, revision: revisionOf(body.content) });
      } catch (err) {
        const conflict = err instanceof PromptRevisionConflict;
        res.status(conflict ? 409 : 400).json({
          error: String(err),
          ...(conflict ? { conflict: true } : {}),
        });
      }
    });

    app.post('/api/prompts/reset', express.json(), (req: Request, res: Response) => {
      const src = this.deps.prompts;
      if (!src?.reset) { res.status(503).json({ error: serverText(this.languageOf(req)).promptsUnavailable }); return; }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const key = typeof body.key === 'string' ? body.key.trim() : '';
      if (!key) { res.status(400).json({ error: serverText(this.languageOf(req)).missingField('key') }); return; }
      try {
        const result = src.reset(key, this.languageOf(req));
        this.deps.log.warn('固定提示词部署覆盖已移除', { key });
        res.json({ ok: true, result });
      } catch (err) {
        res.status(400).json({ error: this.errorText(err, req) });
      }
    });

    app.get('/api/tool-schemas', wrap((req, res) => {
      const src = this.deps.toolSchemas;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).toolSchemasUnavailable }); return; }
      res.json({ tools: src.list(this.languageOf(req)) });
    }));

    app.post('/api/session/reload-prefix', (req: Request, res: Response) => {
      void (async () => {
        const src = this.deps.sessionControl;
        if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).prefixReloadUnavailable }); return; }
        try {
          const result = await src.reloadPrefix(this.languageOf(req));
          this.deps.log.warn('当前session系统前缀已重载(人工)');
          res.json({ ok: true, result });
        } catch (err) {
          this.deps.log.error('重载当前session系统前缀失败', { error: String(err) });
          if (!res.headersSent) res.status(500).json({ error: String(err) });
        }
      })();
    });

    // ---- WebUI Page API:World 与 bot 的控制面唯一通道。----

    app.get('/api/webui/manifest', (req: Request, res: Response) => {
      void this.webUiPages.manifest(this.languageOf(req)).then(
        (manifest) => { if (!res.headersSent) res.json(manifest); },
        (err) => {
          this.deps.log.error('API错误 /api/webui/manifest', { error: String(err) });
          if (!res.headersSent) {
            // manifest 是开页第一个请求;彻底失败也要给一份结构完整的空壳,
            // 否则前端只能把错误当界面显示。
            res.status(500).json({
              protocolVersion: WEBUI_PROTOCOL_VERSION,
              providers: [],
              framework: { capabilities: {} },
              error: String(err),
            });
          }
        },
      );
    });

    /**
     * 状态灯。manifest 的一个薄切片,给秒级轮询用——导航上的灯要跟得上
     * "引擎起来了没",而 manifest 那份带着全部面板与前缀源索引。
     *
     * 失败给 200 + 空表:一次取灯失败不该让导航变成一排问号,下一拍自然会补上。
     */
    app.get(WEBUI_LAMPS_ROUTE, (req: Request, res: Response) => {
      const language = this.languageOf(req);
      const framework = this.deps.providersLamp
        ? { [PROVIDERS_LAMP_ID]: [this.deps.providersLamp(language)] }
        : {};
      void this.webUiPages.lamps(language).then(
        (lamps) => { if (!res.headersSent) res.json({ lamps: { ...framework, ...lamps } }); },
        (err) => {
          this.deps.log.error(`API错误 ${WEBUI_LAMPS_ROUTE}`, { error: String(err) });
          if (!res.headersSent) res.json({ lamps: {} });
        },
      );
    });

    /**
     * Panel RPC。解析失败(没这一页 / 没声明这个面板 / 没有数据面)与
     * 那一页自己抛错是两回事:前者 404/503,后者 500。
     */
    const invokeWebUiPagePanel = (req: Request, res: Response, args: unknown[]): void => {
      const page = String(req.params.provider ?? '');
      const panel = String(req.params.panel ?? '');
      const method = String(req.params.method ?? '');
      const transport = req.method === 'GET' || req.method === 'HEAD' ? 'get' : 'post';
      void this.webUiPages.invoke(page, panel, method, args, transport, this.languageOf(req)).then(
        async (out) => {
          if (res.headersSent) return;
          if (!out.ok) {
            const status = out.failure.kind === 'no-surface'
              ? 503
              : out.failure.kind === 'method-not-allowed'
                ? 405
                : 404;
            res.status(status).json({ error: out.failure.message });
            return;
          }
          await this.sendInvokeResult(req, res, out.value);
        },
      ).catch((err) => {
        this.deps.log.error(`面板调用失败 ${page}/${panel}.${method}`, { error: String(err) });
        if (!res.headersSent) {
          res.status(500).json({ error: String(err) });
        } else if (!res.destroyed) {
          res.destroy(err instanceof Error ? err : new Error(String(err)));
        }
      });
    };

    // GET:轮询读 + <audio src> 这类只能带 URL 的场合。args 经 query 传 JSON 数组。
    const getPanel = wrap((req, res) => {
      const args = parseQueryArgs(req.query.args, serverText(this.languageOf(req)));
      if ('error' in args) { res.status(400).json({ error: args.error }); return; }
      invokeWebUiPagePanel(req, res, args.args);
    });
    // POST:带参调用。base64 音频/图片会经这里,limit 放宽。
    const postPanel = [
      express.json({ limit: '64mb' }),
      wrap((req, res) => {
        const body = (req.body ?? {}) as { args?: unknown };
        if (body.args !== undefined && !Array.isArray(body.args)) {
          res.status(400).json({ error: serverText(this.languageOf(req)).argsNotArray });
          return;
        }
        invokeWebUiPagePanel(req, res, (body.args as unknown[] | undefined) ?? []);
      }),
    ];
    app.get('/api/webui/providers/:provider/panels/:panel/:method', getPanel);
    app.post('/api/webui/providers/:provider/panels/:panel/:method', ...postPanel);
    const previousContractPages = () => this.deps.extensions?.previousContractPages?.() ?? new Set<string>();
    app.get(PREVIOUS_CONTRACT_PANEL_ROUTE, previousContractPagesOnly(previousContractPages), getPanel);
    app.post(PREVIOUS_CONTRACT_PANEL_ROUTE, previousContractPagesOnly(previousContractPages), ...postPanel);

    app.get('/api/usage', wrap(async (req, res) => {
      const src = this.deps.usage;
      if (!src) { res.json({ currency: 'USD', bucket: 'day', from: null, to: null, series: [], totals: null, byRole: [], byModel: [] }); return; }
      const BUCKETS = ['auto', 'minute', 'hour', 'day', 'week', 'month'] as const;
      const raw = strParam(req.query.bucket);
      const bucket: UsageBucketOption = (BUCKETS as readonly string[]).includes(raw ?? '') ? (raw as UsageBucketOption) : 'auto';
      const opts: Parameters<WebAppUsageDeps['aggregate']>[0] = { bucket };
      const currency = strParam(req.query.currency);
      if (currency) opts.currency = currency;
      const basis = strParam(req.query.basis);
      if (basis === 'marginal' || basis === 'equivalent') opts.basis = basis;
      const from = strParam(req.query.from);
      if (from) opts.from = from;
      const to = strParam(req.query.to);
      if (to) opts.to = to;
      const days = intParam(req.query.days);
      if (days !== undefined && days >= 1) opts.days = days;
      const dailyTokenDays = intParam(req.query.dailyTokenDays);
      if (dailyTokenDays !== undefined && dailyTokenDays >= 1) opts.dailyTokenDays = dailyTokenDays;
      res.json({ ...(await src.aggregate(opts)), ledger: src.status?.() });
    }));

    app.get('/api/config', wrap((req, res) => {
      const src = this.deps.config;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).configUnavailable }); return; }
      res.json({ groups: src.groups(this.languageOf(req)) });
    }));

    app.get('/api/config/options/:kind', wrap(async (req, res) => {
      const src = this.deps.config;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).configUnavailable }); return; }
      const kind = typeof req.params.kind === 'string' ? req.params.kind : '';
      res.json({ options: await src.options?.(kind, this.languageOf(req)) ?? [] });
    }));

    app.post(PATH_PICKER_ROUTE, express.json({ limit: '16kb' }), (req: Request, res: Response) => {
      const language = this.languageOf(req);
      let options;
      try {
        options = parsePathPickerOptions(req.body, language);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      // 经 Link 挂着的 World 的面板来选路径时,选择框弹在它所在的那台机器上
      const page: unknown = (req.body as { page?: unknown }).page;
      const elsewhere = typeof page === 'string' && page.startsWith('world:')
        ? this.deps.link?.pickPath(page.slice('world:'.length), options, language) ?? null : null;
      if (elsewhere) {
        elsewhere.then((path) => res.json({ path }), (err: unknown) => res.status(503).json({ error: this.errorText(err, req) }));
        return;
      }
      const picker = this.deps.pathPicker ?? nativePathPicker;
      void picker.pick(options, language)
        .then((selected) => validatePickedPath(selected, options, language))
        .then((path) => res.json({ path }))
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          if (err instanceof PathPickerRequestError) {
            res.status(400).json({ error: message });
            return;
          }
          if (err instanceof PathPickerUnavailableError) {
            res.status(503).json({ error: message });
            return;
          }
          this.deps.log.error('本机路径选择器失败', { error: message });
          res.status(500).json({ error: message });
        });
    });

    app.post('/api/config', express.json(), wrap((req, res) => {
      const src = this.deps.config;
      if (!src) { res.status(503).json({ error: serverText(this.languageOf(req)).configUnavailable }); return; }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const groupId = typeof body.group === 'string' ? body.group : '';
      const language = this.languageOf(req);
      const entry = src.groups(language).find((g) => g.group.id === groupId);
      if (!entry) { res.status(400).json({ error: serverText(language).unknownConfigGroup(groupId) }); return; }
      const values = (body.values ?? {}) as Record<string, unknown>;
      const parsed = coerceGroupValues(entry.group, values, language);
      if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return; }
      const result = src.set(groupId, parsed.values, language);
      this.deps.log.warn('配置项已修改', { group: groupId });
      res.json({ ok: true, result, groups: src.groups(language) });
    }));

    /**
     * 扩展的浏览器端产物。**逐个文件发,不挂目录**:URL 里的三段只用来在产物表里
     * 定位一条已加载的记录,文件名必须与那条记录里的 basename 相等——路径不由 URL
     * 拼出来,所以 `..` 与别的文件名都只是查不到。要排在 `/assets` 静态之前。
     *
     * 发的是加载时读进内存的字节,不读磁盘:进程运行期间更新或卸载包,面板仍是已加载的
     * 那个版本。版本在 URL 里,换版本即换 URL,于是可以按 immutable 缓存。
     * 一个包名在一个进程里只加载一次,所以包名加版本只对上一条记录。
     */
    app.get(`${EXTENSION_ASSET_PREFIX}:pkg/:version/:file`, wrap((req, res) => {
      const { pkg, version, file } = req.params;
      const hit = this.extensionAssets().find(
        (a) => extensionAssetSegment(a.packageName) === pkg && extensionAssetSegment(a.version) === version,
      );
      const files = hit
        ? [{ path: hit.jsFile, bytes: hit.jsBytes }, ...(hit.cssFile && hit.cssBytes ? [{ path: hit.cssFile, bytes: hit.cssBytes }] : [])]
        : [];
      const served = files.find((f) => extensionAssetSegment(basename(f.path)) === file);
      if (!served) { res.status(404).end(); return; }
      res.type(extname(served.path) === '.css' ? 'css' : 'js');
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
      res.send(served.bytes);
    }));

    // 构建产物。只有这一条把 dist/web 露出去,且 URL 前缀与 asset-manifest 里
    // 写的 `/assets/` 一致;manifest 之外的 key 根本不会被任何响应引用。
    app.use('/assets', express.static(this.webDistDir, { fallthrough: true, index: false }));

    const publicDir = fileURLToPath(new URL('./public', import.meta.url));

    /**
     * 首页要注入内核入口。入口文件名带内容 hash(缓存需要),所以 index.html 里
     * 写不死它——由服务端查构建产物注入。
     */
    const serveIndex = (_req: Request, res: Response): void => {
      const file = join(publicDir, 'index.html');
      let html: string;
      try {
        html = readTextFile(file);
      } catch (err) {
        res.status(500).send(String(err));
        return;
      }
      /** 语言盖在 `<html lang>` 上:内核在 import 期就读它,框架页面能在模块顶层选串表。 */
      html = html.replace('<html lang="zh-CN">', `<html lang="${languageTag(this.language)}">`);
      /**
       * 部署默认方案与已保存的记录随首页发出,首次渲染前就读得到;没有记录时发 null,
       * 浏览器据此把本机旧记录交上来。转义 `<` 之后正文不可能提前闭合这个 script。
       */
      const injected: InjectedTheme = {
        defaultScheme: this.deps.defaultScheme ?? '',
        theme: this.deps.botDir ? this.readTheme(this.deps.botDir) : null,
      };
      const payload = JSON.stringify(injected).replaceAll('<', '\\u003c');
      html = html.replace(
        '</head>',
        `<script type="application/json" id="${THEME_SCRIPT_ID}">${payload}</script></head>`,
      );
      const core = this.assets.core();
      if (core) {
        /**
         * 认**最后一个** `</body>`。
         *
         * 用 `replace()` 会命中第一处,而页面注释里完全可能出现这个字面量
         * (这份 index.html 的注释就解释过入口是怎么注进来的)——那样 script
         * 标签会被注进注释里,页面一片空白而且看不出原因。踩过一次,记在这里。
         */
        const at = html.lastIndexOf('</body>');
        const tag = `<script type="module" src="${core}"></script>\n`;
        html = at >= 0 ? html.slice(0, at) + tag + html.slice(at) : html + tag;
      }
      res.type('html').send(html);
    };
    app.get('/', wrap(serveIndex));
    app.get('/index.html', wrap(serveIndex));

    app.use(express.static(publicDir));

    return app;
  }
}

/**
 * 发一个本机的图片或视频文件(扩展图标、市场媒体):按类型回 Content-Type、不让浏览器猜类型;SVG 加沙箱 CSP,
 * 直接打开它时里面的脚本也跑不了。
 */
function sendImage(res: express.Response, file: MarketFile, cacheControl: string): void {
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (file.type === 'image/svg+xml') res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  res.type(file.type);
  if ('body' in file) res.send(file.body);
  else res.sendFile(file.file, { cacheControl: false });
}
