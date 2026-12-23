/**
 * 本体一侧:`runLinkBody` 按 `WorldDefinition` 造出 World,经一条 Link 连接接到 Core。断线时留着 World,
 * 自己重连,把没得到回执的可靠消息按原序补发。不引用 Node 的模块,可以打进网页;子进程里的入口在 `child.ts`。
 */
import type {
  AsyncEventStoreReader, CandidateProjector, CognitionResult, DeferredRendered, EventEnvelope, EventStoreReader,
  LogAnchorFields, LogEmitOptions, LogError, Logger, LogLevel, RunPhase, ToolDef, ToolOutcome, World, WorldHost,
} from '../core/types.ts';
import type { Language } from '../core/language.ts';
import type { WorldContext, WorldDefinition, WorldSection } from '../world.ts';
import { declarationOf, linkTools, type BodyAssets } from './declare.ts';
import { LinkClosedError, LinkPeer, type LinkTransport } from './peer.ts';
import {
  contentHash, HELLO_TIMEOUT_MS, LINK_VERSION, MESSAGE_LIMIT_BYTES, OUTBOX_LIMIT,
  type BodyNotes, type BodyPushes, type BodyRequests, type CoreNotes, type CoreRequests, type LinkBlob,
  type LinkDeclaration, type LinkDirs, type LinkFacts, type LinkFrame, type LinkLive, type LinkLog, type LinkPackage,
  type LinkRejectCode, type LinkStatus, type LinkToolReply, type LinkWelcome,
} from './protocol.ts';

/** 重连间隔从这里起翻倍,到上限为止。 */
const RETRY_FIRST_MS = 500;
const RETRY_MAX_MS = 30_000;
/** 有人看这个 World 的页面时,状态多久算一次。 */
const STATUS_WATCHED_MS = 1000;
/** 没人看时只为发现工具表变化。 */
const STATUS_IDLE_MS = 5000;
/** 停下时等 Core 收完最后几条的期限。 */
const FLUSH_MS = 3000;
/** 登记着没被取走的延迟渲染回调的上限;Core 丢弃的延迟事件不会来取。 */
const DEFERRED_LIMIT = 1000;

/** `connecting`:从没连上过;`offline`:连上过、现在断着;`rejected`:Core 拒绝了,不再重试。 */
export type LinkBodyState = 'connecting' | 'online' | 'offline' | 'rejected' | 'stopped';

export interface LinkBodyOptions {
  definition: WorldDefinition<WorldSection>;
  package: LinkPackage;
  /** 开一条到 Core 的连接;连不上时抛错。每次重连都调。 */
  connect(): LinkTransport | Promise<LinkTransport>;
  token?: string;
  /** Core 的 HTTP 接口在这台设备上的地址,`http://主机:端口`;给 World 的 `host.coreApi()` 用。 */
  coreUrl?(): string;
  /** App 自己的那个 World:Core 第一次见到时默认启用。 */
  appWorld?: boolean;
  /** `ctx.secret` 读得到的密钥名。 */
  secrets?: readonly string[];
  /** 读 `promptDocs[].path`;World 没有提示词模板时可以不给。 */
  readFile?(path: string): string;
  assets?: BodyAssets;
  /** 起本体的一方已经替它报过声明时,那一份的标识;本体造出来的和那一份有出入时以那一份为准。 */
  declHash?: string;
  /** 交给 World 的目录;缺省都是空串。 */
  dirs?: LinkDirs;
  pickPath?(options: unknown, language: Language): Promise<string | null>;
  onState?(state: LinkBodyState, detail?: { code?: LinkRejectCode; message: string }): void;
  /** 日志发给 Core;断着时交给它。 */
  onOfflineLog?(log: LinkLog): void;
  /** false 时断了不重连:子进程的通道断开就是父进程没了。 */
  reconnect?: boolean;
  /** World 停着、也没有面板在用它。 */
  onIdle?(): void;
}

export interface LinkBody {
  readonly state: LinkBodyState;
  /** 立刻重试一次,不等退避;手机 App 回到前台时调。 */
  retry(): void;
  /** 停掉 World 并断开。 */
  stop(): Promise<void>;
}

const LOG_ANCHORS = ['sess', 'round', 'resp', 'call', 'ev', 'task'] as const;

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v);

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function logError(value: unknown): LogError {
  if (value instanceof Error) return { name: value.name, message: value.message, ...(value.stack ? { stack: value.stack } : {}) };
  return { name: 'Error', message: typeof value === 'string' ? value : JSON.stringify(value) ?? String(value) };
}

function linkLogger(send: (log: LinkLog) => void, area: string, anchors: LogAnchorFields = {}): Logger {
  const emit = (level: LogLevel, msg: string, opts: LogEmitOptions = {}): void => {
    const log: LinkLog = { level, area, msg, atMs: Date.now(), ...anchors };
    if (opts.event !== undefined) log.event = opts.event;
    if (opts.durMs !== undefined) log.durMs = opts.durMs;
    for (const key of LOG_ANCHORS) if (opts[key] !== undefined) (log as unknown as Plain)[key] = opts[key];
    let { data, err } = opts;
    if (data instanceof Error) { err ??= data; data = undefined; }
    if (isPlain(data) && err === undefined && data.err !== undefined) {
      const { err: inner, ...rest } = data;
      err = inner;
      data = Object.keys(rest).length ? rest : undefined;
    }
    if (data !== undefined) { try { JSON.stringify(data); log.data = data; } catch { log.data = String(data); } }
    if (err !== undefined) log.err = logError(err);
    send(log);
  };
  return {
    trace: (m, d) => emit('trace', m, { data: d }),
    debug: (m, d) => emit('debug', m, { data: d }),
    info: (m, d) => emit('info', m, { data: d }),
    warn: (m, d) => emit('warn', m, { data: d }),
    error: (m, d) => emit('error', m, { data: d }),
    emit,
    child: (sub) => linkLogger(send, area ? `${area}.${sub}` : sub, anchors),
  };
}

/** 就地换成新的值,沿途对象的身份不变;新的一份里没有的键删掉。 */
function replaceInPlace(target: Plain, next: Plain): void {
  for (const key of Object.keys(target)) if (!(key in next)) delete target[key];
  for (const [key, value] of Object.entries(next)) {
    const current = target[key];
    if (isPlain(value) && isPlain(current)) replaceInPlace(current, value);
    else target[key] = value;
  }
}

/** 深合并进 target;数组整体替换。 */
function mergeInPlace(target: Plain, patch: Plain): void {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const current = target[key];
    if (isPlain(value) && isPlain(current)) mergeInPlace(current, value);
    else target[key] = isPlain(value) ? structuredClone(value) : value;
  }
}

function blobBytes(value: unknown): number {
  if (value instanceof Uint8Array) return value.byteLength;
  if (value === null || typeof value !== 'object') return 0;
  return Object.values(value).reduce<number>((sum, item) => sum + blobBytes(item), 0);
}

/** 只用来认出是不是同一次运行;`crypto.randomUUID` 在明文 http 的页面里没有。 */
const randomId = (): string =>
  Array.from({ length: 4 }, () => Math.floor(Math.random() * 0x1_0000_0000).toString(16).padStart(8, '0')).join('');

interface OutboxEntry { seq: number; m: string; p: unknown; bytes: number; resolve(value: unknown): void; reject(err: Error): void }

const unavailable = (what: string): never => {
  throw new Error(`经 Cortico Link 的 World 用不了同步的 ${what},改用异步的那一个`);
};
const syncStore: EventStoreReader = {
  get: () => unavailable('host.store'),
  latestCursor: () => unavailable('host.store'),
  range: () => unavailable('host.store'),
  around: () => unavailable('host.store'),
  grep: () => unavailable('host.store'),
};

export function runLinkBody(options: LinkBodyOptions): LinkBody {
  return new BodyRuntime(options);
}

class BodyRuntime implements LinkBody {
  state: LinkBodyState = 'connecting';

  private readonly instance = randomId();
  /** 配置段的活对象:World 拿着它的引用,更新都就地改。 */
  private readonly cfg: Plain;
  private secrets: Record<string, string> = {};
  private facts: LinkFacts = { model: { error: '还不知道当前模型' }, contextWindow: null, accepts: {}, botName: '', language: 'zh', paused: false };
  private api: LinkWelcome['api'];
  private cognition = false;
  private readonly dirs: LinkDirs;
  private timezone = 'UTC';

  private world: World;
  private running = false;
  /** 启动、停止按收到的顺序逐个做。 */
  private lifecycle: Promise<unknown> = Promise.resolve();

  private peer: LinkPeer | null = null;
  /** 收到过这条连接的 `welcome`。 */
  private online = false;
  private everOnline = false;
  private session: string | null = null;
  private retryMs = RETRY_FIRST_MS;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private stopping: Promise<void> | null = null;

  private readonly outbox: OutboxEntry[] = [];
  private outboxBytes = 0;
  private nextSeq = 1;
  /** 出箱清空或者断开时调;停下时等它。 */
  private flushed: (() => void) | null = null;
  private dropped = 0;

  private readonly calls = new Map<number, AbortController>();
  private readonly projectorIds = new Map<CandidateProjector, number>();
  private readonly projectors = new Map<number, CandidateProjector>();
  private readonly deferred = new Map<number, () => DeferredRendered | null | Promise<DeferredRendered | null>>();
  private nextDeferred = 1;
  /** 还没离开队列的本 World 事件;重连时对照 Core 报的那份补上通知。 */
  private readonly waiting = new Map<number, EventEnvelope>();
  private readonly streams = new Map<number, { message?: (text: string) => void; closed?: () => void }>();

  private languages: Language[] = [];
  private lastWeb = '';
  private lastTools: string;
  private lastOutput = '';
  private statusTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly declaration: LinkDeclaration;
  private readonly declarationHash: string;
  private readonly log: Logger;
  private readonly host: WorldHost;

  constructor(private readonly options: LinkBodyOptions) {
    const { definition } = options;
    this.cfg = definition.defaults() as unknown as Plain;
    this.dirs = options.dirs ?? { botDir: '', packageDir: '', dataDir: '', repoRoot: '' };
    this.log = linkLogger((log) => this.sendLog(log), '');
    this.host = this.makeHost();
    this.world = definition.create(this.context());
    if (this.world.id !== definition.id) throw new Error(`World 实例的 id 是 ${this.world.id},定义写的是 ${definition.id}`);
    this.declaration = declarationOf(definition, this.world, {
      package: options.package,
      readFile: options.readFile ?? ((path) => { throw new Error(`没有给 readFile,读不了提示词模板 ${path}`); }),
      ...(options.secrets ? { secrets: options.secrets } : {}),
      ...(options.assets ? { assets: options.assets } : {}),
    });
    this.lastTools = options.declHash ? '' : JSON.stringify(this.declaration.tools);
    this.declarationHash = options.declHash ?? contentHash(JSON.stringify(this.declaration));
    void this.connect();
  }

  // ── 连接 ──────────────────────────────────────────────────────────

  retry(): void {
    if (!this.retryTimer) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryMs = RETRY_FIRST_MS;
    void this.connect();
  }

  stop(): Promise<void> { return this.stopping ??= this.shutDown(); }

  private async shutDown(): Promise<void> {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.statusTimer) clearTimeout(this.statusTimer);
    try {
      // World 停下时写回的配置、推的事件照常送
      await this.serial(() => this.stopWorld(false));
      if (this.outbox.length && this.online) {
        await new Promise<void>((done) => {
          this.flushed = done;
          setTimeout(done, FLUSH_MS);
        });
      }
    } finally {
      this.stopped = true;
      this.peer?.close('stopped');
      this.failOutbox('World 已停止');
      this.setState('stopped');
    }
  }

  private setState(state: LinkBodyState, detail?: { code?: LinkRejectCode; message: string }): void {
    this.state = state;
    this.options.onState?.(state, detail);
  }

  private async connect(): Promise<void> {
    let transport: LinkTransport;
    try {
      transport = await this.options.connect();
    } catch (err) {
      this.disconnected(errorText(err));
      return;
    }
    if (this.stopping) { transport.close('stopped'); return; }
    const peer: LinkPeer = new LinkPeer(transport, {
      request: (method, params, id) => this.onRequest(method as keyof CoreRequests, params, id),
      note: (method, params) => this.onNote(method as keyof CoreNotes, params),
      frame: (frame) => {
        if (frame.t === 'welcome' || frame.t === 'reject') clearTimeout(greeting);
        this.onFrame(peer, frame);
      },
      closed: (reason) => {
        clearTimeout(greeting);
        if (this.peer !== peer) return;
        this.peer = null;
        this.disconnected(reason);
      },
    });
    const greeting = setTimeout(() => peer.close(`${HELLO_TIMEOUT_MS / 1000} 秒没有等到 welcome`), HELLO_TIMEOUT_MS);
    this.peer = peer;
    peer.send({
      t: 'hello', link: LINK_VERSION, world: this.options.definition.id, instance: this.instance, decl: { hash: this.declarationHash },
      ...(this.options.token ? { token: this.options.token } : {}),
      ...(this.options.appWorld ? { appWorld: true as const } : {}),
      ...(this.session ? { resume: { session: this.session } } : {}),
    });
  }

  private disconnected(reason: string): void {
    this.online = false;
    this.flushed?.();
    for (const call of this.calls.values()) call.abort();
    this.calls.clear();
    const streams = [...this.streams.values()];
    this.streams.clear();
    for (const stream of streams) stream.closed?.();
    this.languages = [];
    if (this.stopped || this.state === 'rejected') return;
    this.setState(this.everOnline ? 'offline' : 'connecting', { message: reason });
    if (this.options.reconnect === false || this.stopping) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.connect(); }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
  }

  private onFrame(peer: LinkPeer, frame: LinkFrame): void {
    if (frame.t === 'need-decl') {
      peer.send({ t: 'decl', hash: this.declarationHash, decl: this.declaration });
    } else if (frame.t === 'reject') {
      this.setState('rejected', { code: frame.code, message: frame.message });
      peer.close(frame.code);
    } else if (frame.t === 'welcome') {
      this.onWelcome(peer, frame);
    } else if (frame.t === 'done') {
      const at = this.outbox.findIndex((entry) => entry.seq === frame.seq);
      if (at < 0) return;
      const entry = this.outbox.splice(at, 1)[0]!;
      this.outboxBytes -= entry.bytes;
      if (frame.e === undefined) entry.resolve(frame.v);
      else entry.reject(new Error(frame.e));
      if (!this.outbox.length) this.flushed?.();
    }
  }

  private onWelcome(peer: LinkPeer, frame: LinkWelcome): void {
    this.session = frame.session;
    this.timezone = frame.core.timezone;
    this.facts = { ...this.facts, botName: frame.core.name, language: frame.core.language };
    this.api = frame.api;
    this.retryMs = RETRY_FIRST_MS;
    this.online = true;
    this.everOnline = true;
    this.lastWeb = '';
    this.lastOutput = '';
    if (!frame.enabled) void this.serial(() => this.stopWorld(true));
    if (this.dropped > 0) this.note('dropped', { count: this.dropped });
    this.dropped = 0;
    for (const { seq, m, p } of this.outbox) peer.send({ t: 'push', seq, m, p, late: true });
    this.setState('online');
    this.scheduleStatus(0);
  }

  // ── 发给 Core ─────────────────────────────────────────────────────

  private note<M extends keyof BodyNotes>(method: M, params: BodyNotes[M]): void {
    if (this.online) this.peer?.note(method, params);
  }

  private async request<M extends keyof BodyRequests>(method: M, params: BodyRequests[M][0]): Promise<BodyRequests[M][1]> {
    if (!this.online || !this.peer) throw new LinkClosedError('与 Core 的连接断着');
    return await this.peer.request(method, params) as BodyRequests[M][1];
  }

  private push<M extends keyof BodyPushes>(method: M, params: BodyPushes[M][0]): Promise<BodyPushes[M][1]> {
    if (this.stopped) return Promise.reject(new LinkClosedError('World 已停止'));
    return new Promise((resolve, reject) => {
      const entry: OutboxEntry = {
        seq: this.nextSeq++, m: method, p: params, bytes: blobBytes(params), resolve: resolve as (value: unknown) => void, reject,
      };
      this.outbox.push(entry);
      this.outboxBytes += entry.bytes;
      if (this.online) this.peer?.send({ t: 'push', seq: entry.seq, m: entry.m, p: entry.p });
      else this.trimOutbox();
    });
  }

  private trimOutbox(): void {
    while (this.outbox.length > OUTBOX_LIMIT || (this.outbox.length > 1 && this.outboxBytes > MESSAGE_LIMIT_BYTES)) {
      const entry = this.outbox.shift()!;
      this.outboxBytes -= entry.bytes;
      this.dropped++;
      entry.reject(new LinkClosedError('断线期间攒得太多,这一条丢掉了'));
    }
  }

  private failOutbox(reason: string): void {
    for (const entry of this.outbox.splice(0)) entry.reject(new LinkClosedError(reason));
    this.outboxBytes = 0;
  }

  private sendLog(log: LinkLog): void {
    if (this.online) this.note('log', log);
    else this.options.onOfflineLog?.(log);
  }

  // ── Core 发来的 ───────────────────────────────────────────────────

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.lifecycle.then(work);
    this.lifecycle = result.catch(() => undefined);
    return result;
  }

  private async onRequest(method: keyof CoreRequests, params: unknown, id: number): Promise<unknown> {
    type P<M extends keyof CoreRequests> = CoreRequests[M][0];
    switch (method) {
      case 'start': return this.serial(() => this.startWorld(params as P<'start'>));
      case 'stop': {
        const world = await this.serial(() => this.stopWorld(true));
        if (!world?.shutdownVerification) return null;
        return { checks: Object.fromEntries((params as P<'stop'>).languages.map((language) => [language, world.shutdownVerification!(language)])) };
      }
      case 'tool': return this.runTool(params as P<'tool'>, id);
      case 'env': return this.world.envPromptVars();
      case 'panel': {
        const { panel, method: name, args, language } = params as P<'panel'>;
        const invoke = this.world.webUi?.(language).invoke;
        if (!invoke) throw new Error('这个 World 没有面板方法');
        try { return await invoke(panel, name, args); } finally { this.scheduleStatus(0); }
      }
      case 'options': {
        const { kind, language } = params as P<'options'>;
        return this.options.definition.configOptions?.(kind, language) ?? [];
      }
      case 'storage-clear': {
        const { key, language } = params as P<'storage-clear'>;
        const part = this.world.webUi?.(language).storage?.find((p) => p.key === key);
        if (!part) throw new Error(`没有存储项 ${key}`);
        try { return await part.clear(); } finally { this.scheduleStatus(0); }
      }
      case 'render': {
        const { token } = params as P<'render'>;
        const render = this.deferred.get(token);
        this.deferred.delete(token);
        const out = await render?.() ?? null;
        return typeof out === 'string' ? { text: out } : out;
      }
      case 'project': {
        const { projector, candidates } = params as P<'project'>;
        const project = this.projectors.get(projector);
        if (!project) throw new Error(`没有登记过投影函数 ${projector}`);
        return project(candidates.map((candidate) => ({ ...candidate, project })));
      }
      case 'asset': {
        const { hash } = params as P<'asset'>;
        const { client, style, icon } = this.options.assets ?? {};
        const { assets } = this.declaration;
        const bytes = hash === assets.client?.hash ? client : hash === assets.style?.hash ? style : hash === assets.icon?.hash ? icon?.bytes : undefined;
        if (!bytes) throw new Error(`没有资产 ${hash}`);
        return bytes;
      }
      case 'pick-path': {
        if (!this.options.pickPath) throw new Error('这台设备不能选本机路径');
        const { options, language } = params as P<'pick-path'>;
        return this.options.pickPath(options, language);
      }
      default: throw new Error(`unknown method ${String(method)}`);
    }
  }

  private onNote(method: keyof CoreNotes, params: unknown): void {
    type P<M extends keyof CoreNotes> = CoreNotes[M];
    switch (method) {
      case 'cancel': this.calls.get((params as P<'cancel'>).id)?.abort(); return;
      case 'config': replaceInPlace(this.cfg, (params as P<'config'>).cfg); this.scheduleStatus(0); return;
      case 'secrets': this.secrets = (params as P<'secrets'>).secrets; return;
      case 'facts': this.facts = params as P<'facts'>; return;
      case 'caps': this.cognition = (params as P<'caps'>).cognition; return;
      case 'state': this.onState(params as P<'state'>); return;
      case 'phase': if (this.running) this.world.onRunPhase?.(params as RunPhase); return;
      case 'output': {
        const tap = this.running ? this.world.outputTap?.() : undefined;
        if (tap) for (const event of (params as P<'output'>).events) tap.onEvent(event);
        return;
      }
      case 'output-end': {
        const tap = this.running ? this.world.outputTap?.() : undefined;
        const end = params as P<'output-end'>;
        if (end.kind === 'round') tap?.onRoundEnd?.();
        else tap?.onAbort?.(end.reason);
        return;
      }
      case 'settled': {
        const { events, outcome } = params as P<'settled'>;
        for (const event of events) this.waiting.delete(event.cursor);
        if (this.running) this.world.onEventsSettled?.(events, outcome);
        return;
      }
      case 'turn-ended': if (this.running) this.world.onTurnEnded?.((params as P<'turn-ended'>).context); return;
      case 'handoff-ended': if (this.running) this.world.onHandoffEnded?.(); return;
      case 'idle': if (!this.running) this.options.onIdle?.(); return;
      case 'languages': this.languages = (params as P<'languages'>).languages; this.scheduleStatus(0); return;
      case 'stream-open': this.openStream(params as P<'stream-open'>); return;
      case 'stream-data': {
        const { conn, text } = params as P<'stream-data'>;
        this.streams.get(conn)?.message?.(text);
        return;
      }
      case 'stream-close': {
        const { conn } = params as P<'stream-close'>;
        const stream = this.streams.get(conn);
        this.streams.delete(conn);
        stream?.closed?.();
        return;
      }
      default: // 认不出的通知忽略
    }
  }

  private applyLive(live: LinkLive): void {
    replaceInPlace(this.cfg, live.cfg);
    this.secrets = live.secrets;
    this.facts = live.facts;
    this.cognition = live.caps.cognition;
  }

  private onState(state: CoreNotes['state']): void {
    this.applyLive(state);
    if (!this.running) return;
    if (state.phase) this.world.onRunPhase?.(state.phase);
    const pending = new Set(state.pending);
    const gone = [...this.waiting.values()].filter((event) => !pending.has(event.cursor));
    for (const event of gone) this.waiting.delete(event.cursor);
    if (gone.length) this.world.onEventsSettled?.(gone, 'delivered');
  }

  private async startWorld(params: CoreRequests['start'][0]): Promise<CoreRequests['start'][1]> {
    this.applyLive(params);
    this.timezone = params.timezone;
    if (!this.running) await this.launch();
    const tools = linkTools(this.world.tools());
    this.lastTools = JSON.stringify(tools);
    this.scheduleStatus(0);
    return { tools };
  }

  private async launch(): Promise<void> {
    const ctx = this.context();
    this.options.definition.preflight?.(ctx);
    this.world = this.options.definition.create(ctx);
    await this.world.start(this.host);
    this.running = true;
  }

  /** 停掉正在跑的 World 并回它;`rebuild` 时换一个没启动的实例,供声明与面板读。没在跑时回 null。 */
  private async stopWorld(rebuild: boolean): Promise<World | null> {
    if (!this.running) return null;
    const world = this.world;
    this.running = false;
    try {
      await world.stop();
    } finally {
      this.deferred.clear();
      this.waiting.clear();
      if (rebuild) this.world = this.options.definition.create(this.context());
    }
    return world;
  }

  private async runTool(call: CoreRequests['tool'][0], id: number): Promise<LinkToolReply> {
    if (!this.running) throw new Error('World 没有在运行');
    const tool = this.world.tools().find((t: ToolDef) => t.name === call.name);
    if (!tool) throw new Error(`没有工具 ${call.name}`);
    const queued: EventEnvelope[] = [];
    const control = new AbortController();
    this.calls.set(id, control);
    const anchors: LogAnchorFields = {
      sess: call.role, ...(call.callId ? { call: call.callId } : {}), ...(call.round !== null ? { round: call.round } : {}),
    };
    try {
      const out: string | ToolOutcome = await tool.handler(call.args, {
        role: call.role,
        log: linkLogger((log) => this.sendLog(log), '', anchors),
        queueExternalEvents: (events) => { queued.push(...events); },
        ...(call.callId ? { callId: call.callId } : {}),
        ...(call.round !== null ? { round: call.round } : {}),
        signal: control.signal,
      });
      const reply = (typeof out === 'string' ? { text: out } : out) as LinkToolReply;
      return queued.length ? { ...reply, queued } : reply;
    } finally {
      this.calls.delete(id);
    }
  }

  private openStream({ conn, panel, language }: CoreNotes['stream-open']): void {
    const handlers: { message?: (text: string) => void; closed?: () => void } = {};
    this.streams.set(conn, handlers);
    const isOpen = (): boolean => this.streams.get(conn) === handlers;
    const close = (reason?: string): void => {
      if (!isOpen()) return;
      this.streams.delete(conn);
      this.note('stream-close', { conn, ...(reason ? { reason } : {}) });
      handlers.closed?.();
    };
    const stream = this.world.webUi?.(language).stream;
    if (!stream) { close('no stream'); return; }
    try {
      stream(panel, {
        get open() { return isOpen(); },
        send: (text: string) => { if (isOpen()) this.note('stream-data', { conn, text }); },
        close,
        onMessage: (cb) => { handlers.message = cb; },
        onClose: (cb) => { handlers.closed = cb; },
      });
    } catch (err) {
      this.log.error('面板推送通道出错', { panel, err });
      close(errorText(err));
    }
  }

  // ── 状态 ──────────────────────────────────────────────────────────

  private scheduleStatus(delayMs = this.languages.length ? STATUS_WATCHED_MS : STATUS_IDLE_MS): void {
    if (this.statusTimer) clearTimeout(this.statusTimer);
    if (this.stopped || !this.online) return;
    this.statusTimer = setTimeout(() => { this.reportStatus(); this.scheduleStatus(); }, delayMs);
    (this.statusTimer as { unref?: () => void }).unref?.();
  }

  /** 灯、徽标、链接、存储占用、工具表和要不要输出流;和上次报的一样时不发。 */
  private reportStatus(): void {
    if (!this.online) return;
    try {
      const web: LinkStatus['web'] = {};
      for (const language of this.languages) {
        const { lamps, badges, links, storage } = this.world.webUi?.(language) ?? {};
        web[language] = {
          ...(lamps ? { lamps } : {}),
          ...(badges ? { badges } : {}),
          ...(links ? { links } : {}),
          ...(storage ? { storage: Object.fromEntries(storage.map((part) => {
            try { return [part.key, part.stat()]; } catch (err) { return [part.key, errorText(err)]; }
          })) } : {}),
        };
      }
      const tap = this.running ? this.world.outputTap?.() : undefined;
      const output: LinkStatus['output'] = tap ? { externalizes: tap.silent ? 'never' : 'default' } : false;
      const tools = linkTools(this.world.tools());
      const now = { web: JSON.stringify(web), tools: JSON.stringify(tools), output: JSON.stringify(output) };
      if (now.web === this.lastWeb && now.tools === this.lastTools && now.output === this.lastOutput) return;
      const status: LinkStatus = { web, output, ...(now.tools === this.lastTools ? {} : { tools }) };
      this.lastWeb = now.web;
      this.lastTools = now.tools;
      this.lastOutput = now.output;
      this.note('status', status);
    } catch (err) {
      this.log.error('World 的状态读不出', { err });
    }
  }

  // ── 给 World 的装配句柄与宿主 ─────────────────────────────────────

  private context(): WorldContext<WorldSection> {
    const runtime = this;
    return {
      id: this.options.definition.id,
      cfg: this.cfg as unknown as WorldSection,
      get timezone() { return runtime.timezone; },
      get botName() { return runtime.facts.botName; },
      get botDir() { return runtime.dirs.botDir; },
      get packageDir() { return runtime.dirs.packageDir; },
      get dataDir() { return runtime.dirs.dataDir; },
      get repoRoot() { return runtime.dirs.repoRoot; },
      secret: (name) => {
        if (!this.options.secrets?.includes(name)) throw new Error(`密钥 ${name} 没有在包清单的 cortico.secrets 里列出`);
        return this.secrets[name] ?? '';
      },
      storeSecret: (name, value) => {
        this.secrets = { ...this.secrets, [name]: value };
        this.push('store-secret', { name, value }).catch((err: unknown) => this.log.error('密钥没有存下', { name, err }));
      },
      persist: (patch) => {
        mergeInPlace(this.cfg, patch as Plain);
        this.push('persist', { patch: patch as Plain }).catch((err: unknown) => this.log.error('配置没有写回', { err }));
      },
      restart: async () => { await this.request('restart', {}); },
    };
  }

  /** 记下要投递的事件,离开队列时通知 World;World 没实现那个通知时不记。 */
  private watch(events: readonly EventEnvelope[]): void {
    if (this.world.onEventsSettled) for (const event of events) this.waiting.set(event.cursor, event);
  }

  private makeHost(): WorldHost {
    const runtime = this;
    const read = (method: keyof EventStoreReader) => (...args: unknown[]) => this.request('store', { method, args });
    const storeAsync = {
      get: async (cursor: number) => (await read('get')(cursor)) ?? undefined,
      latestCursor: read('latestCursor'),
      range: read('range'),
      around: read('around'),
      grep: read('grep'),
    } as AsyncEventStoreReader;
    const cognition: NonNullable<WorldHost['cognition']> = {
      request: async (req): Promise<CognitionResult> => {
        try { return await this.request('cognition', { req }); } catch (err) { return { error: errorText(err) }; }
      },
    };
    return {
      pushEvent: async ({ source: _source, run: _run, blobs, ...event }, opts) => {
        const envelope = await this.push('event', { event: { ...event, ...(blobs ? { blobs: blobs as LinkBlob[] } : {}) }, ...opts });
        if (opts?.deliver !== false) this.watch([envelope]);
        return envelope;
      },
      pushDeferred: ({ render, ...event }, opts) => {
        const token = this.nextDeferred++;
        this.deferred.set(token, render);
        if (this.deferred.size > DEFERRED_LIMIT) this.deferred.delete(this.deferred.keys().next().value!);
        this.push('deferred', { token, ...event, ...(opts?.trigger ? { trigger: opts.trigger } : {}) }).catch(() => this.deferred.delete(token));
      },
      pushCandidate: async ({ project, sourceEvents, ...spec }, opts) => {
        let projector = this.projectorIds.get(project);
        if (projector === undefined) {
          projector = this.projectorIds.size + 1;
          this.projectorIds.set(project, projector);
          this.projectors.set(projector, project);
        }
        const envelopes = await this.push('candidate', {
          projector, sourceEvents: [...sourceEvents] as BodyPushes['candidate'][0]['sourceEvents'], ...spec, ...(opts?.trigger ? { trigger: opts.trigger } : {}),
        });
        this.watch(envelopes);
        return envelopes;
      },
      store: syncStore,
      storeAsync,
      drainPendingEvents: async (filter) => {
        const wanted = (await this.request('pending', {})).filter(filter).map((event) => event.cursor);
        if (!wanted.length) return [];
        const taken = await this.request('take', { cursors: wanted });
        for (const event of taken) this.waiting.delete(event.cursor);
        return taken;
      },
      withdrawPending: async (cursor) => {
        const done = await this.request('withdraw', { cursor });
        if (done) this.waiting.delete(cursor);
        return done;
      },
      promotePending: (cursor, trigger) => this.request('promote', { cursor, trigger }),
      modelFacts: {
        model: () => {
          if (typeof this.facts.model !== 'string') throw new Error(this.facts.model.error);
          return this.facts.model;
        },
        accepts: (mime) => {
          const known = this.facts.accepts[mime];
          if (known === undefined) this.note('want-mime', { mime });
          return known ?? false;
        },
        contextWindow: () => this.facts.contextWindow ?? undefined,
      },
      blob: () => unavailable('host.blob'),
      blobAsync: (handle) => this.request('blob', { handle }),
      reportUsage: (usage, opts) => {
        this.push('usage', { usage, ...(opts ? { opts } : {}) }).catch((err: unknown) => this.log.warn('用量没有报上去', { err }));
      },
      llmStalls: (withinMs) => this.request('llm-stalls', { withinMs }),
      refreshPrefix: async () => {
        const tools = linkTools(this.world.tools());
        this.lastTools = JSON.stringify(tools);
        await this.request('refresh', { tools });
      },
      language: () => this.facts.language,
      paused: () => this.facts.paused,
      coreApi: () => {
        const { coreUrl, token } = this.options;
        if (coreUrl) return { url: coreUrl(), headers: token ? { authorization: `Bearer ${token}` } : {} };
        return this.api ?? null;
      },
      get cognition() { return runtime.cognition ? cognition : undefined; },
      log: this.log,
    };
  }
}
