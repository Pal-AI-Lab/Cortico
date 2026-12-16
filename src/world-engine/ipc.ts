/**
 * 主进程代理(`proxy.ts`)与引擎子进程(`child.ts`)之间的消息。IPC 走 JSON:消息里只有可序列化的数据,
 * 闭包留在各自一侧,另一侧用请求去调。
 *
 * 类型参数:`S` 是 World 的配置段,`Init` 是构造子进程 World 的一次性参数,`State` 是 World 随状态
 * 推送给代理的自有数据。
 */
import type { LogNote } from '../core/ipc-logger.ts';
import type {
  BlobInput, CandidateEventSpec, CandidateProjection, CandidateSourceEvent, CognitionRequest, CognitionResult,
  EventEnvelope, EventOrigin, EventStoreReader, EventTag, IncompleteTurnContext, LLMUsage, PushOptions,
  ShutdownExternalCheck, TriggerMode, WorldHost, WorldWebUiDecl,
} from '../core/types.ts';
import type { Language } from '../core/language.ts';

/** 构造子进程 World 的一次性参数;World 在此之上加自己的字段。 */
export interface EngineInit<S> {
  cfg: S;
  /** 代理声明了密钥名时由它填:子进程 World 读得到的密钥的现值。 */
  secrets?: Record<string, string>;
  /** 代理填:启动这一刻的模型事实。 */
  facts?: ModelFactsSnapshot;
}

/** 按 `WorldContext` 创建 World 时的初始化参数:装配句柄里能过进程的那些字段。 */
export interface ContextEngineInit<S> extends EngineInit<S> {
  id: string;
  timezone: string;
  botName: string;
  botDir: string;
  packageDir: string;
  dataDir: string;
  repoRoot: string;
}

/** 附件过 IPC 的形状:新字节转成 base64,已有句柄的原样过。 */
export type IpcBlob =
  | { b64: string; mime: string; name?: string; fallbackText: string }
  | { handle: string; fallbackText: string };

export function blobsToIpc(blobs: readonly BlobInput[]): IpcBlob[] {
  return blobs.map((b) => ('bytes' in b
    ? { b64: Buffer.from(b.bytes).toString('base64'), mime: b.mime, fallbackText: b.fallbackText, ...(b.name ? { name: b.name } : {}) }
    : b));
}

export function blobsFromIpc(blobs: readonly IpcBlob[]): BlobInput[] {
  return blobs.map((b) => ('b64' in b
    ? { bytes: Buffer.from(b.b64, 'base64'), mime: b.mime, fallbackText: b.fallbackText, ...(b.name ? { name: b.name } : {}) }
    : b));
}

/** 把一条带附件的记录换成过 IPC 的形状,或换回来;没有附件的原样返回。 */
export function withIpcBlobs<T extends { blobs?: readonly BlobInput[] }>(value: T): Omit<T, 'blobs'> & { blobs?: IpcBlob[] } {
  const { blobs, ...rest } = value;
  return blobs ? { ...rest, blobs: blobsToIpc(blobs) } : rest;
}

export function withBlobInputs<T extends { blobs?: readonly IpcBlob[] }>(value: T): Omit<T, 'blobs'> & { blobs?: BlobInput[] } {
  const { blobs, ...rest } = value;
  return blobs ? { ...rest, blobs: blobsFromIpc(blobs) } : rest;
}

/** 候选过 IPC 的形状:`project` 留在子进程,按登记号对上。 */
export type IpcCandidate = Omit<CandidateEventSpec, 'project'>;

/** 投影结果过 IPC 的形状。 */
export interface IpcProjection {
  candidateIndexes: readonly number[];
  event: Omit<CandidateProjection['event'], 'blobs'> & { blobs?: IpcBlob[] };
}

/** 主 → 子:要回执的请求 */
export type EngineRequest<Init> =
  | { kind: 'init'; init: Init }
  /** 主进程传入的轮序号；未知时为 null。回执是 `IpcToolReply`。 */
  | {
      kind: 'tool'; name: string; args: Record<string, unknown>; role: string;
      callId: string | null; round: number | null;
    }
  /** 回执与错误按 language 措辞。 */
  | { kind: 'panel'; panel: string; method: string; args: unknown[]; language: Language }
  | { kind: 'storage-clear'; key: string; language: Language }
  /** 投递时调用子进程登记的渲染回调；null 表示不生成事件正文。 */
  | { kind: 'render-deferred'; type: string }
  /** 投递时调用子进程登记的投影函数,回执是 `IpcProjection[]`。 */
  | { kind: 'project'; projector: number; candidates: IpcCandidate[] }
  | { kind: 'env-prompt-vars' }
  /** 回执是停止之后的关机核验结果(`ShutdownChecks`);World 没有这个成员时为 null。 */
  | { kind: 'shutdown' };

/**
 * 工具回执过 IPC 的形状:图片字节在子进程转成 base64,主进程还原成 BlobInput。
 * 已有句柄的附件原样过。
 */
export interface IpcToolOutcome {
  text: string;
  failed?: true;
  blobs?: IpcBlob[];
}

export interface IpcToolReply {
  out: string | IpcToolOutcome;
  /** 工具执行期间经 `ctx.queueExternalEvents` 交出的事件。 */
  queued?: EventEnvelope[];
}

/** 每种上报语言各一份关机核验结果。 */
export type ShutdownChecks = Partial<Record<Language, readonly ShutdownExternalCheck[]>>;

/** 一次读取的结果:值,或读取时抛的错的消息。 */
export type FactRead<T> = { value: T } | { error: string };

/** `WorldHost.modelFacts` 的快照;`accepts` 只含代理声明过的 MIME。 */
export interface ModelFactsSnapshot {
  model: FactRead<string>;
  /** 未知时值为 null。 */
  contextWindow: FactRead<number | null>;
  accepts: Record<string, FactRead<boolean>>;
}

/** 主 → 子:单向投递 */
export type EngineCast<S> =
  /** x-hot 配置快照(整段替换值,不换对象身份) */
  | { kind: 'config'; cfg: S }
  /** 主进程可选宿主能力的当前状态；子进程据此提供或移除对应句柄。 */
  | { kind: 'caps'; cognition: boolean }
  /** 密钥现值,整表替换。 */
  | { kind: 'secrets'; secrets: Record<string, string> }
  | { kind: 'model-facts'; facts: ModelFactsSnapshot }
  | { kind: 'turn-ended'; context?: IncompleteTurnContext }
  /** 面板推送通道:主进程这头有一条连接接上、收到一帧、断开。 */
  | { kind: 'stream-open'; stream: number; panel: string; language: Language }
  | { kind: 'stream-message'; stream: number; text: string }
  | { kind: 'stream-closed'; stream: number };

/** StoragePart 的可序列化描述(stat 现值随状态推送,clear 走请求) */
export interface StorageStat {
  key: string;
  label: string;
  kind: 'disk' | 'memory';
  location?: string;
  danger?: boolean;
  note?: string;
  order?: number;
  stat: string;
}

/** `webUi()` 里随运行状态变的那部分。 */
export type EngineStatusDecl = Pick<WorldWebUiDecl, 'lamps' | 'badges' | 'links'>;

/** 子 → 主:单向通知 */
export type EngineNote<State> =
  | LogNote
  | { kind: 'usage'; usage: LLMUsage; opts?: Parameters<WorldHost['reportUsage']>[1] }
  /** 渲染回调保存在子进程；主进程登记待投递项，投递时发送 render-deferred 请求。 */
  | {
      kind: 'arm-deferred';
      type: string;
      senderKey?: string;
      meta?: Record<string, unknown>;
      tags?: readonly EventTag[];
      trigger?: TriggerMode;
    }
  | {
      kind: 'status';
      /** 每种界面语言各一份;子进程算哪几种由它的入口定,代理取不到的语言读它的基础语言。 */
      decl: Partial<Record<Language, EngineStatusDecl>>;
      /** 存储占用,同样每种界面语言各一份。 */
      storage: Partial<Record<Language, StorageStat[]>>;
      state: State;
    }
  | { kind: 'store-secret'; name: string; value: string }
  /** 子进程 World 写回配置段的补丁;子进程已先改了自己那份。 */
  | { kind: 'persist'; patch: Record<string, unknown> }
  /** 面板推送通道:子进程 World 往一条连接发一帧、关掉它。 */
  | { kind: 'stream-send'; stream: number; data: string }
  | { kind: 'stream-close'; stream: number; reason?: string };

/** 子进程调用宿主并等待结果。跨进程 drain 仅支持读取本 World 来源的事件。 */
export type HostRequest =
  | {
      kind: 'push';
      evt: Omit<EventEnvelope, 'cursor' | 'origin' | 'contextDelivery' | 'blobs'> & { origin?: EventOrigin; blobs?: IpcBlob[] };
      opts?: PushOptions;
    }
  /** `projector` 是子进程给投影函数的登记号,同一个函数始终同一个号。 */
  | {
      kind: 'push-candidate';
      projector: number;
      sourceEvents: Array<Omit<CandidateSourceEvent, 'blobs'> & { blobs?: IpcBlob[] }>;
      gateText: string;
      value: unknown;
      origin?: EventOrigin;
      trigger?: TriggerMode;
    }
  | { kind: 'drain' }
  | { kind: 'store'; method: keyof EventStoreReader; args: unknown[] }
  /** 回执是 `{ b64, mime }` 或 null。 */
  | { kind: 'blob'; handle: string }
  /**
   * 主进程按 World 声明的工具名校验 req.tools。
   * 宿主能力不可用时，error 由代理的 `cognitionAbsent()` 给出。
   */
  | { kind: 'cognition'; req: CognitionRequest }
  /** 让装配层重启这个 World;子进程会在这次调用回执之前被停掉。 */
  | { kind: 'restart' };

/** host.cognition.request 的跨进程返回值。 */
export type CognitionReply = CognitionResult;

export type MainToChild<S, Init> =
  | { t: 'req'; id: number; req: EngineRequest<Init> }
  | { t: 'hrep'; id: number; ok: boolean; value?: unknown; error?: string }
  | { t: 'cast'; cast: EngineCast<S> };

export type ChildToMain<State> =
  | { t: 'rep'; id: number; ok: boolean; value?: unknown; error?: string }
  | { t: 'hreq'; id: number; req: HostRequest }
  | { t: 'note'; note: EngineNote<State> };
