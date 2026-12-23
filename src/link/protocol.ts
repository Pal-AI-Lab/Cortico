/**
 * Cortico Link 的消息形状:Core 与一个 World 的本体之间一条连接上走的全部内容。两侧与两种传输
 * (WebSocket、子进程通道)共用。只有类型、常量和纯函数,可以打进网页。
 *
 * 消息是 JSON 文本帧;值里的 `Uint8Array` 换成 `{ $bin: 编号 }`,字节走先发的二进制帧(见 `frames.ts`)。
 */
import type {
  CandidateEventSpec, CandidateProjection, CandidateSourceEvent, CognitionRequest, DescribeText, EventDescribe,
  EventEnvelope, EventOrigin, EventStoreReader, EventTag, IncompleteTurnContext, LLMUsage, LogAnchorFields, LogError,
  LogLevel, PromptVarDecl, PushOptions, RunPhase, ShutdownExternalCheck, StoragePart, ToolDef, ToolDescribe,
  ToolOutcome, TriggerMode, WorldPanelDecl, WorldWebUiDecl,
} from '../core/types.ts';
import type { ConfigGroup } from '../core/config-schema.ts';
import type { Language } from '../core/language.ts';
import type { StreamEvent } from '../protocol/open-responses/generated.ts';
import type { Charge } from '../core/generation.ts';

/** 预览期间两侧要完全相同;冻结成 `1.0` 之后主版本相同即可。 */
export const LINK_VERSION = '1.0-preview.5';

/** 包清单 `cortico.link` 与本机实现的规范是不是同一个主版本;清单里不写预览号。 */
export function supportsLink(declared: string): boolean {
  return declared.split('.')[0] === LINK_VERSION.split('.')[0];
}

/** 两侧报的版本能不能连。 */
export function linkCompatible(peer: string): boolean {
  return peer === LINK_VERSION;
}

export const LINK_PATH = '/link/v1';
/** 给别的设备用的端口的缺省值。 */
export const LINK_PORT = 17790;
/** 连上后等 `hello` 的期限。 */
export const HELLO_TIMEOUT_MS = 10_000;
/** 这么久没发过东西就发一次 `ping`。 */
export const PING_IDLE_MS = 10_000;
/** 这么久没收到任何东西就当断线:容得下丢两次心跳。 */
export const SILENCE_LIMIT_MS = 30_000;
/** 一条消息连同附件的上限,与 WebUI 面板调用的请求体上限相同。 */
export const MESSAGE_LIMIT_BYTES = 64 * 1024 * 1024;
/** 本体断线时最多攒这么多条可靠消息,附件合计不超过一条消息的上限。 */
export const OUTBOX_LIMIT = 1000;
/** 环境提示词变量等本体回的期限,与 Core 等延迟渲染的期限相同;到期用上次的值。 */
export const ENV_TIMEOUT_MS = 3000;
/** 停止 World 等回执的期限;Core 给 World `stop()` 20 秒,留 5 秒给收尾。 */
export const STOP_TIMEOUT_MS = 15_000;
/** 起本体等它接上的期限;重依赖的包冷启动要十几秒。 */
export const WAKE_TIMEOUT_MS = 60_000;

/** 附件里新带的字节或 Core 已有的句柄;形状同 `BlobInput`。 */
export type LinkBlob =
  | { bytes: Uint8Array; mime: string; name?: string; fallbackText: string }
  | { handle: string; fallbackText: string };

// ── 声明 ────────────────────────────────────────────────────────────

/** 每种语言一份,`zh` 与 `en` 必有。 */
export type PerLanguage<T> = { zh: T; en: T } & Partial<Record<Language, T>>;

export type LinkTool = Omit<ToolDef, 'handler'>;

/** 提示词模板连正文一起报给 Core,Core 存成文件再读。 */
export interface LinkPromptDoc {
  key: string;
  title: string;
  description: string;
  role?: 'envPrompt' | 'prefix';
  vars?: PromptVarDecl[];
  content: string;
}

export type LinkStorageDecl = Omit<StoragePart, 'stat' | 'clear'>;

/** `webUi(language)` 里不随运行状态变的部分。 */
export interface LinkWebUi {
  label?: string;
  panels?: WorldPanelDecl[];
  promptDocs?: LinkPromptDoc[];
  storage?: LinkStorageDecl[];
  config?: ConfigGroup[];
  /** 有 `invoke`、`stream` 成员。 */
  invoke?: true;
  stream?: true;
}

/** World 实现了的可选成员;没列的 Core 不调。 */
export type LinkHook = 'turn-ended' | 'handoff-ended' | 'settled' | 'phase' | 'output' | 'options' | 'checks';

/** World id 用在文件名和配置键里:小写字母、数字、连字符,首尾是字母或数字。 */
export const WORLD_ID = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
/** `contentHash` 的结果,用作存产物的文件名。 */
const ASSET_HASH = /^[0-9a-f]{32}$/;

/** Core 落盘和建页面要用到的几项合不合规矩;合时为 null,否则是哪一项。 */
export function declarationProblem(decl: LinkDeclaration): string | null {
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!isObject(decl)) return 'decl';
  if (typeof decl.id !== 'string' || !WORLD_ID.test(decl.id)) return 'id';
  if (typeof decl.label !== 'string') return 'label';
  if (!isObject(decl.package) || typeof decl.package.name !== 'string' || typeof decl.package.version !== 'string') return 'package';
  if (!isObject(decl.defaults)) return 'defaults';
  if (!Array.isArray(decl.tools) || !decl.tools.every((tool) => isObject(tool) && typeof tool.name === 'string')) return 'tools';
  if (!Array.isArray(decl.hooks)) return 'hooks';
  if (!Array.isArray(decl.secrets) || !decl.secrets.every((name) => typeof name === 'string')) return 'secrets';
  if (!isObject(decl.webUi) || !isObject(decl.webUi.zh) || !isObject(decl.webUi.en)) return 'webUi';
  if (!isObject(decl.assets) || !Object.values(decl.assets).every((asset) => typeof asset?.hash === 'string' && ASSET_HASH.test(asset.hash))) return 'assets';
  return null;
}

export interface LinkAsset { hash: string; size: number }

export interface LinkPackage {
  name: string;
  version: string;
  displayName?: string;
  description?: string;
  os?: string[];
}

/** 装包的一侧报给 Core 的全部静态内容。 */
export interface LinkDeclaration {
  id: string;
  label: string;
  package: LinkPackage;
  /** 配置段默认值,含 `enabled`。 */
  defaults: Record<string, unknown> & { enabled: boolean };
  tools: LinkTool[];
  describe?: { tools: readonly ToolDescribe[]; events: readonly EventDescribe[] };
  hooks: LinkHook[];
  /** 本体从 `ctx.secret` 读的密钥名。 */
  secrets: string[];
  webUi: PerLanguage<LinkWebUi>;
  /** 面板的浏览器产物与图标;Core 没有这一份时用 `asset` 请求来取。 */
  assets: { client?: LinkAsset; style?: LinkAsset; icon?: LinkAsset & { mime: string } };
}

// ── 握手 ────────────────────────────────────────────────────────────

export interface LinkHello {
  t: 'hello';
  link: string;
  /** 配对得到的 token;子进程通道与 Core 本机端口上可以没有。 */
  token?: string;
  world: string;
  /** 本体这次运行的随机 id;重连时不变。 */
  instance: string;
  decl: { hash: string };
  /** 这个 World 是 App 自己的那个:Core 第一次见到时默认启用。 */
  appWorld?: true;
  /** 重连时带上次 `welcome` 给的 session。 */
  resume?: { session: string };
  /**
   * Hub 替一个没在跑的本体占着位置:Core 知道这个 World 装在哪、能不能起,要用时发 `wake`,本体自己另开一条连接顶掉这一条。
   */
  asleep?: true;
}

export interface LinkWelcome {
  t: 'welcome';
  /** 这个 Core 进程的随机 id。 */
  session: string;
  /** 与 `hello.resume` 是同一个 session,World 的状态接着用。 */
  resumed: boolean;
  enabled: boolean;
  core: { id: string; name: string; version: string; language: Language; timezone: string };
  /** 同机的本体打开 Core 的 HTTP 接口用;别处的本体用自己连过来的地址和 token。 */
  api?: { url: string; headers: Record<string, string> };
}

/** Core 没存过 `hello.decl.hash` 那份声明:本体回 `decl`,Core 收下后才发 `welcome`。 */
export interface LinkNeedDecl { t: 'need-decl' }

export type LinkRejectCode = 'version' | 'token' | 'world-taken' | 'bad-hello' | 'replaced';

export interface LinkReject { t: 'reject'; code: LinkRejectCode; message: string }

export interface LinkDeclFrame { t: 'decl'; hash: string; decl: LinkDeclaration }

// ── 握手之后的帧 ─────────────────────────────────────────────────────

export type LinkFrame =
  | LinkHello | LinkNeedDecl | LinkDeclFrame | LinkWelcome | LinkReject
  | { t: 'req'; id: number; m: string; p: unknown }
  | { t: 'res'; id: number; v?: unknown; e?: string }
  | { t: 'note'; m: string; p: unknown }
  | { t: 'push'; seq: number; m: string; p: unknown; late?: true }
  | { t: 'done'; seq: number; v?: unknown; e?: string }
  | { t: 'ping' } | { t: 'pong' };

/** 模型事实。`accepts` 只含问过的与常见的 MIME;没有的由本体用 `want-mime` 要。 */
export interface LinkFacts {
  model: string | { error: string };
  contextWindow: number | null;
  accepts: Record<string, boolean>;
  /** Bot 的显示名、部署配置的语言、事件投递是否暂停着。 */
  botName: string;
  language: Language;
  paused: boolean;
}

/** 启动或重连时交给本体的现状。 */
export interface LinkLive {
  cfg: Record<string, unknown>;
  secrets: Record<string, string>;
  facts: LinkFacts;
  caps: { cognition: boolean };
}

/** 交给 World 的目录;别处的本体用自己那台机器上的。 */
export interface LinkDirs { botDir: string; packageDir: string; dataDir: string; repoRoot: string }

export interface LinkToolReply extends Omit<ToolOutcome, 'blobs'> {
  blobs?: LinkBlob[];
  /** 工具执行期间经 `ctx.queueExternalEvents` 交出的事件。 */
  queued?: EventEnvelope[];
}

/** Core → 本体的请求:方法名 → [参数, 回值]。 */
export interface CoreRequests {
  /** 只发给 `asleep` 的连接:把本体起起来。本体接上后这条连接被顶掉;起不来时回错误。 */
  wake: [Record<string, never>, null];
  start: [LinkLive & { timezone: string }, { tools: LinkTool[] }];
  stop: [{ languages: Language[] }, { checks: Partial<Record<Language, readonly ShutdownExternalCheck[]>> } | null];
  tool: [{ name: string; args: Record<string, unknown>; role: string; callId: string | null; round: number | null }, LinkToolReply];
  env: [Record<string, never>, Record<string, string> | null];
  panel: [{ panel: string; method: string; args: unknown[]; language: Language }, unknown];
  options: [{ kind: string; language: Language }, Array<{ value: string; label: string }>];
  'storage-clear': [{ key: string; language: Language }, string];
  render: [{ token: number }, { text: string; blobs?: LinkBlob[] } | null];
  project: [{ projector: number; candidates: Array<Omit<CandidateEventSpec, 'project'>> }, readonly CandidateProjection[]];
  asset: [{ hash: string }, Uint8Array];
  'pick-path': [{ options: unknown; language: Language }, string | null];
}

/** Core → 本体的通知。 */
export interface CoreNotes {
  cancel: { id: number };
  config: { cfg: Record<string, unknown> };
  secrets: { secrets: Record<string, string> };
  facts: LinkFacts;
  caps: { cognition: boolean };
  /** 重连后发一次;`pending` 是本 World 还没投递的事件。 */
  state: LinkLive & { phase: RunPhase | null; pending: number[] };
  phase: RunPhase;
  output: { events: StreamEvent[] };
  'output-end': { kind: 'round' } | { kind: 'abort'; reason: string };
  settled: { events: readonly EventEnvelope[]; outcome: 'delivered' | 'discarded' };
  'turn-ended': { context?: IncompleteTurnContext };
  'handoff-ended': Record<string, never>;
  /** 有人在看哪几种语言的页面;`status` 只用算这几种。 */
  languages: { languages: Language[] };
  'stream-open': { conn: number; panel: string; language: Language };
  'stream-data': { conn: number; text: string };
  'stream-close': { conn: number };
  /** World 停着,也没有面板在用本体:为这个 World 单独起的进程可以退出。 */
  idle: Record<string, never>;
}

/** 事件里由 Core 填的字段不在内。 */
export type LinkEvent = Omit<EventEnvelope, 'cursor' | 'origin' | 'contextDelivery' | 'blobs' | 'source' | 'run'> & {
  origin?: EventOrigin;
  blobs?: LinkBlob[];
};

/** 本体 → Core 的可靠消息:断线时攒着,重连后按原序补发。 */
export interface BodyPushes {
  event: [{ event: LinkEvent } & PushOptions, EventEnvelope];
  candidate: [{
    projector: number;
    sourceEvents: Array<Omit<CandidateSourceEvent, 'blobs'> & { blobs?: LinkBlob[] }>;
    gateText: string;
    value: unknown;
    origin?: EventOrigin;
    trigger?: TriggerMode;
  }, readonly EventEnvelope[]];
  deferred: [{
    token: number;
    type: string;
    senderKey?: string;
    meta?: Record<string, unknown>;
    tags?: readonly EventTag[];
    origin?: EventOrigin;
    trigger?: TriggerMode;
  }, null];
  usage: [{ usage: LLMUsage; opts?: { model?: string; label?: string; charges?: Charge[] } }, null];
  persist: [{ patch: Record<string, unknown> }, null];
  'store-secret': [{ name: string; value: string }, null];
}

/** 本体 → Core 的请求;断线时立刻失败。 */
export interface BodyRequests {
  store: [{ method: keyof EventStoreReader; args: unknown[] }, unknown];
  blob: [{ handle: string }, { bytes: Uint8Array; mime: string } | null];
  pending: [Record<string, never>, EventEnvelope[]];
  take: [{ cursors: number[] }, EventEnvelope[]];
  withdraw: [{ cursor: number }, boolean];
  promote: [{ cursor: number; trigger: 'flush' | 'preempt' | 'interrupt' }, boolean];
  cognition: [{ req: CognitionRequest }, { text: string } | { error: string }];
  'llm-stalls': [{ withinMs: number }, number];
  restart: [Record<string, never>, null];
  /** 工具或环境段变了,请 Core 重建前缀;重建完才回。 */
  refresh: [{ tools: LinkTool[] }, null];
}

export interface LinkStatus {
  web: Partial<Record<Language, Pick<WorldWebUiDecl, 'lamps' | 'badges' | 'links'> & { storage?: Record<string, string> }>>;
  /** 与上次不同时才带。 */
  tools?: LinkTool[];
  /** 此刻要不要 `output`;`externalizes` 为 false 表示这个接收器不会把输出说出去。 */
  output: false | { externalizes: 'default' | 'never' };
}

export interface LinkLog extends LogAnchorFields {
  level: LogLevel;
  area: string;
  msg: string;
  event?: string;
  durMs?: number;
  data?: unknown;
  err?: LogError;
  atMs: number;
}

/** 本体 → Core 的通知。 */
export interface BodyNotes {
  status: LinkStatus;
  log: LinkLog;
  'want-mime': { mime: string };
  /** 断线期间攒不下丢掉的可靠消息条数;在补发之前发。 */
  dropped: { count: number };
  'stream-data': { conn: number; text: string };
  'stream-close': { conn: number; reason?: string };
}

export type { DescribeText };

/**
 * 内容标识:声明与资产变没变用它比。不是安全校验。两个种子各出 64 位,十六进制连写。
 */
export function contentHash(data: string | Uint8Array): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  let out = '';
  for (let seed = 1; seed <= 2; seed++) {
    let a = 0xdeadbeef ^ seed;
    let b = 0x41c6ce57 ^ seed;
    for (const byte of bytes) {
      a = Math.imul(a ^ byte, 2654435761);
      b = Math.imul(b ^ byte, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    out += (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}
