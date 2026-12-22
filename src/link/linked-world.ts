/**
 * Core 一侧:一个本体在别处(Core 起的子进程,或另一台设备)的 World。Core 不加载 World 的代码,工具表、页面、
 * 配置组和提示词都照声明画,调用经连接转给本体。连接断开时 World 仍挂着:工具留在前缀里,调用回失败回执,
 * 环境提示词变量用上次的值。
 *
 * `LinkedWorld` 跨实例重建一直在;装配层每次 `create()` 拿到的是读写它的一个薄实例。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  CandidateProjector, EventEnvelope, EventStoreReader, Logger, OutputTap, PromptDocDecl, RunPhase, ShutdownExternalCheck,
  ToolCallContext, ToolDef, ToolOutcome, TriggerMode, World, WorldHost, WorldLifecycleEvent, WorldStreamSocket, WorldWebUiDecl,
} from '../core/types.ts';
import type { Language } from '../core/language.ts';
import type { WorldContext, WorldDefinition, WorldSection } from '../world.ts';
import { nowIso } from '../core/util.ts';
import { fallbackLanguage } from './declare.ts';
import { LinkClosedError, LinkRemoteError, type LinkPeer } from './peer.ts';
import {
  contentHash, ENV_TIMEOUT_MS, OUTBOX_LIMIT, STOP_TIMEOUT_MS,
  type BodyNotes, type BodyPushes, type BodyRequests, type CoreNotes, type CoreRequests, type LinkDeclaration,
  type LinkDirs, type LinkFacts, type LinkLive, type LinkTool, type LinkToolReply,
} from './protocol.ts';
import { linkText } from './strings.ts';

/** 连着的时候多久比对一次配置、密钥、模型事实,变了就发。 */
const LIVE_SAMPLE_MS = 1000;
/** 延迟事件渲染等本体的期限,短于主循环等它的 3 秒。 */
const RENDER_TIMEOUT_MS = 2500;
/** 断开这么久还没连回来才告诉 Persona:手机切一下后台、Hub 重启都在这之内。 */
const DISCONNECT_NOTICE_MS = 5000;
/** 这么久没有页面按某种语言来读,就不再请本体算那种语言的状态。 */
const LANGUAGE_IDLE_MS = 30_000;
/** 启动时就告诉本体收不收的附件类型;别的由它问。 */
const COMMON_MIMES = [
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'audio/wav', 'audio/mpeg', 'video/mp4', 'application/pdf',
];

/** 起停本体的一方。远处的本体由它自己的 Hub 起,没有这个。 */
export interface BodySupervisor {
  /** 起本体并等它连上(`LinkedWorld.attach` 被调用过)。 */
  start(): Promise<void>;
  /** 本体的 World 停好之后收掉它的进程。 */
  stop(): Promise<void>;
}

export interface LinkedWorldOptions {
  decl: LinkDeclaration;
  /** 存提示词模板的目录。 */
  dir: string;
  /** 给模型看的回执用的语言。 */
  language: Language;
  timezone: string;
  /** 本体所在的机器叫什么;同机时缺省。 */
  place?: () => string;
  supervisor?: BodySupervisor;
  /** 同机子进程用的目录,由装配句柄给。 */
  shareDirs?: boolean;
  /** World 没挂着时日志落在这里。 */
  log: Logger;
  lifecycle(event: WorldLifecycleEvent): void;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** 断线期间攒下的事件补发时不打断 bot 正在做的事。 */
function calm(trigger: TriggerMode | undefined): TriggerMode | undefined {
  return trigger === 'preempt' || trigger === 'interrupt' ? 'flush' : trigger;
}

export class LinkedWorld {
  decl: LinkDeclaration;
  private tools: LinkTool[];
  private promptDocs: Partial<Record<Language, PromptDocDecl[]>> = {};

  private host: WorldHost | null = null;
  private ctx: WorldContext<WorldSection> | null = null;
  private peer: LinkPeer | null = null;
  private startError: string | null = null;
  private starting = false;
  /** `start()` 正等着 supervisor 把本体起好;它自己随后启动 World。 */
  private bringingUp = false;
  private parting = false;

  /** 本体这次运行的 id 与它的可靠消息的去重记录。 */
  private instance = '';
  private lastSeq = 0;
  private readonly replies = new Map<number, { v?: unknown; e?: string }>();
  private pushes: Promise<void> = Promise.resolve();
  /** 本次连上之后收到的补发事件条数与本体报的丢弃条数。 */
  private replayed = 0;
  private dropped = 0;
  private readonly undelivered = new Set<number>();
  private readonly projects = new Map<number, CandidateProjector>();

  private web: BodyNotes['status']['web'] = {};
  private output: BodyNotes['status']['output'] = false;
  private lastEnv: Record<string, string> | null = null;
  /** 最近一次建前缀时本体不在,也没有上次的值。 */
  private envMissing = false;
  private checks: Partial<Record<Language, readonly ShutdownExternalCheck[]>> | null = null;
  private phase: RunPhase | null = null;

  private readonly languages = new Map<Language, number>();
  private lastLanguages = '';
  private readonly mimes = new Set(COMMON_MIMES);
  private last: { [K in 'cfg' | 'secrets' | 'facts' | 'caps']?: string } = {};
  private sampler: ReturnType<typeof setInterval> | null = null;

  private readonly streams = new Map<number, WorldStreamSocket>();
  private nextConn = 1;

  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private noticed = false;

  constructor(private readonly options: LinkedWorldOptions) {
    this.decl = options.decl;
    this.tools = options.decl.tools;
    this.writePromptDocs();
  }

  get id(): string { return this.decl.id; }
  get connected(): boolean { return this.peer !== null; }
  /** World 挂着,或者正在挂上。 */
  get mountedNow(): boolean { return this.host !== null; }
  /** 本体与 Core 不在同一台机器。 */
  get remote(): boolean { return this.options.supervisor === undefined; }
  private get place(): string { return this.options.place?.() ?? linkText(this.options.language).thisMachine; }

  /** 换成新的一份声明;装配层随后重建前缀才到模型。 */
  redeclare(decl: LinkDeclaration): void {
    this.decl = decl;
    this.tools = decl.tools;
    this.web = {};
    this.writePromptDocs();
  }

  /** 模板正文存成文件:前缀和提示词编辑页都按路径读。文件名带内容标识,改了就是新文件。 */
  private writePromptDocs(): void {
    this.promptDocs = {};
    const dir = join(this.options.dir, 'prompts', this.decl.id);
    for (const [language, ui] of Object.entries(this.decl.webUi) as Array<[Language, LinkDeclaration['webUi']['zh']]>) {
      if (!ui.promptDocs?.length) continue;
      mkdirSync(dir, { recursive: true });
      this.promptDocs[language] = ui.promptDocs.map(({ content, ...doc }) => {
        const path = join(dir, `${contentHash(content)}.md`);
        writeFileSync(path, content);
        return { ...doc, path };
      });
    }
  }

  definition(): WorldDefinition<WorldSection> {
    return {
      id: this.decl.id,
      label: this.decl.label,
      defaults: () => structuredClone(this.decl.defaults),
      ...(this.decl.describe ? { describe: this.decl.describe } : {}),
      ...(this.decl.hooks.includes('options') ? { configOptions: (kind, language) => this.optionsOf(kind, language) } : {}),
      create: (ctx) => this.instanceFor(ctx),
    };
  }

  private async optionsOf(kind: string, language: Language): Promise<Array<{ value: string; label: string }>> {
    if (!this.peer) return [];
    return this.request('options', { kind, language });
  }

  // ── 装配层拿到的实例 ──────────────────────────────────────────────

  private instanceFor(ctx: WorldContext<WorldSection>): World {
    const has = (hook: LinkDeclaration['hooks'][number]): boolean => this.decl.hooks.includes(hook);
    return {
      id: this.decl.id,
      envPromptVars: () => this.envPromptVars(),
      tools: () => this.tools.map((tool): ToolDef => ({ ...tool, handler: (args, call) => this.callTool(tool.name, args, call) })),
      webUi: (language = 'zh') => this.webUi(language),
      start: (host) => this.start(host, ctx),
      stop: () => this.stop(),
      ...(has('output') ? { outputTap: () => this.outputTap() } : {}),
      ...(has('turn-ended') ? { onTurnEnded: (context) => this.note('turn-ended', context ? { context } : {}) } : {}),
      ...(has('handoff-ended') ? { onHandoffEnded: () => this.note('handoff-ended', {}) } : {}),
      onEventsSettled: (events, outcome) => {
        for (const event of events) this.undelivered.delete(event.cursor);
        if (has('settled')) this.note('settled', { events, outcome });
      },
      ...(has('phase') ? { onRunPhase: (phase) => { this.phase = phase; this.note('phase', phase); } } : {}),
      ...(has('checks') ? { shutdownVerification: (language) => this.shutdownChecks(language) } : {}),
    } satisfies World;
  }

  private async start(host: WorldHost, ctx: WorldContext<WorldSection>): Promise<void> {
    this.host = host;
    this.ctx = ctx;
    this.checks = null;
    this.startError = null;
    this.undelivered.clear();
    try {
      if (this.options.supervisor && !this.peer) {
        this.bringingUp = true;
        try { await this.options.supervisor.start(); } finally { this.bringingUp = false; }
      }
      if (this.peer) await this.startBody();
    } catch (err) {
      this.host = null;
      this.ctx = null;
      await this.options.supervisor?.stop().catch(() => undefined);
      throw err;
    }
  }

  private async startBody(): Promise<void> {
    const { host, ctx } = this;
    if (!host || !ctx) return;
    this.starting = true;
    try {
      const live = this.live();
      this.remember(live);
      await this.request('start', {
        ...live, botName: ctx.botName, language: this.options.language, timezone: this.options.timezone,
        ...(this.options.shareDirs ? { dirs: this.dirsOf(ctx) } : {}),
      });
      this.startError = null;
      this.note('state', { ...live, phase: this.phase, pending: [...this.undelivered] });
    } finally {
      this.starting = false;
    }
  }

  private dirsOf({ botDir, packageDir, dataDir, repoRoot }: WorldContext<WorldSection>): LinkDirs {
    return { botDir, packageDir, dataDir, repoRoot };
  }

  /** Core 要关机了:别处的本体不停,它自己等 Core 回来。 */
  part(): void { this.parting = this.remote; }

  private async stop(): Promise<void> {
    this.cancelNotice();
    try {
      if (this.peer && !this.parting) {
        const out = await this.request('stop', { languages: ['zh', 'en', this.options.language] }, STOP_TIMEOUT_MS);
        this.checks = out?.checks ?? null;
      }
    } finally {
      this.host = null;
      this.ctx = null;
      this.output = false;
      await this.options.supervisor?.stop();
    }
  }

  private shutdownChecks(language: Language): readonly ShutdownExternalCheck[] {
    const checks = this.checks?.[language] ?? this.checks?.[fallbackLanguage(language)];
    if (!checks) throw new Error(`「${this.decl.label}」没有交回核验结果`);
    return checks;
  }

  private async envPromptVars(): Promise<Record<string, string> | null> {
    this.envMissing = !this.peer && this.lastEnv === null;
    if (!this.peer) return this.lastEnv;
    this.pushLive();
    try {
      this.lastEnv = await this.request('env', {}, ENV_TIMEOUT_MS);
    } catch (err) {
      // 本体自己抛的错照进程内的样子处理:这个 World 读取失败
      if (err instanceof LinkRemoteError) throw err;
    }
    return this.lastEnv;
  }

  private async callTool(name: string, args: Record<string, unknown>, call: ToolCallContext): Promise<string | ToolOutcome> {
    const t = linkText(this.options.language);
    if (!this.peer) return { text: t.notConnected(this.decl.label), failed: true };
    if (this.starting || this.startError) return { text: t.notRunning(this.decl.label), failed: true };
    this.pushLive();
    try {
      const { queued, ...reply } = await this.request('tool', {
        name, args, role: call.role, callId: call.callId ?? null, round: call.round ?? null,
      }, undefined, call.signal) as LinkToolReply;
      if (queued?.length) call.queueExternalEvents?.(queued);
      return reply;
    } catch (err) {
      if (err instanceof LinkClosedError) return { text: t.lostDuringCall(this.decl.label), failed: true };
      throw err;
    }
  }

  private outputTap(): OutputTap | undefined {
    const { output, peer } = this;
    if (!peer || !output) return undefined;
    return {
      onEvent: (event) => this.note('output', { events: [event] }),
      ...(output.externalizes === 'never' ? { silent: true as const } : {}),
      onRoundEnd: () => this.note('output-end', { kind: 'round' }),
      onAbort: (reason) => this.note('output-end', { kind: 'abort', reason }),
    };
  }

  private webUi(language: Language): WorldWebUiDecl {
    this.languages.set(language, Date.now());
    this.pushLanguages();
    const t = linkText(language);
    const base = fallbackLanguage(language);
    const decl = this.decl.webUi[language] ?? this.decl.webUi[base];
    const live = this.web[language] ?? this.web[base] ?? {};
    const lamp = this.startError ? { state: 'error' as const, hint: t.lampStartFailed(this.startError) }
      : this.starting ? { state: 'loading' as const, hint: t.lampStarting }
        : this.peer ? { state: 'online' as const, hint: t.lampOnline(this.place) }
          : { state: 'offline' as const, hint: t.lampOffline(this.place) };
    const { promptDocs: _docs, storage, invoke, stream, ...rest } = decl;
    const offline = (): Error => new Error(t.offlinePanel(this.place));
    return {
      ...rest,
      lamps: [{ label: t.lamp, ...lamp }, ...live.lamps ?? []],
      ...(live.badges ? { badges: live.badges } : {}),
      ...(live.links ? { links: live.links } : {}),
      promptDocs: this.promptDocs[language] ?? this.promptDocs[base] ?? [],
      ...(storage ? {
        storage: storage.map((part) => ({
          ...part,
          stat: () => live.storage?.[part.key] ?? '',
          clear: async () => {
            if (!this.peer) throw offline();
            return this.request('storage-clear', { key: part.key, language });
          },
        })),
      } : {}),
      ...(invoke ? {
        invoke: async (panel: string, method: string, args: unknown[]) => {
          if (!this.peer) throw offline();
          this.pushLive();
          return this.request('panel', { panel, method, args, language });
        },
      } : {}),
      ...(stream ? { stream: (panel: string, socket: WorldStreamSocket) => this.openStream(panel, socket, language) } : {}),
    };
  }

  private openStream(panel: string, socket: WorldStreamSocket, language: Language): void {
    if (!this.peer) { socket.close(linkText(language).offlinePanel(this.place)); return; }
    const conn = this.nextConn++;
    this.streams.set(conn, socket);
    socket.onMessage((text) => this.note('stream-data', { conn, text }));
    socket.onClose(() => { if (this.streams.delete(conn)) this.note('stream-close', { conn }); });
    this.note('stream-open', { conn, panel, language });
  }

  // ── 连接 ──────────────────────────────────────────────────────────

  /**
   * 接上一条握过手的连接;旧的那条由调用方先关掉。World 挂着时随即(重新)启动本体,本体已经在跑时那一步
   * 只更新它手上的现状。`held` 时不启动:装配层随后要(重新)挂上这个 World,由那一步启动。
   */
  attach(peer: LinkPeer, instance: string, held = false): void {
    if (instance !== this.instance) {
      this.instance = instance;
      this.lastSeq = 0;
      this.replies.clear();
      this.projects.clear();
      this.undelivered.clear();
    }
    this.peer = peer;
    this.replayed = 0;
    this.dropped = 0;
    this.web = {};
    this.output = false;
    this.last = {};
    this.lastLanguages = '';
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    this.sampler ??= setInterval(() => this.pushLive(), LIVE_SAMPLE_MS);
    this.sampler.unref?.();
    this.pushLanguages();
    if (!this.host || this.bringingUp || held) return;
    void this.startBody().then(
      async () => {
        // 前缀是在本体不在时建的,没有它的环境段
        if (this.envMissing) await this.host?.refreshPrefix?.();
        if (this.noticed) this.reportReconnected();
        // 同机的本体连接断开只会是进程没了,重起后的 World 从头开始
        else if (this.options.supervisor) this.options.lifecycle({ kind: 'restarted', id: this.decl.id, label: this.decl.label });
      },
      (err: unknown) => {
        if (err instanceof LinkClosedError) return;
        this.startError = errorText(err);
        this.logger.error('World 在连上之后没能启动', { err });
      },
    );
  }

  /** 这条连接断了;不是当前那条时不管。 */
  detach(peer: LinkPeer): void {
    if (this.peer !== peer) return;
    this.peer = null;
    if (this.sampler) clearInterval(this.sampler);
    this.sampler = null;
    this.output = false;
    const streams = [...this.streams.values()];
    this.streams.clear();
    for (const socket of streams) socket.close(linkText(this.options.language).offlinePanel(this.place));
    if (!this.host || this.noticed) return;
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      this.noticed = true;
      this.options.lifecycle({ kind: 'disconnected', id: this.decl.id, label: this.decl.label });
    }, DISCONNECT_NOTICE_MS);
    this.noticeTimer.unref?.();
  }

  private reportReconnected(): void {
    this.noticed = false;
    this.options.lifecycle({ kind: 'reconnected', id: this.decl.id, label: this.decl.label, replayed: this.replayed, dropped: this.dropped });
  }

  private cancelNotice(): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    this.noticed = false;
  }

  private get logger(): Logger { return this.host?.log ?? this.options.log; }

  private note<M extends keyof CoreNotes>(method: M, params: CoreNotes[M]): void {
    this.peer?.note(method, params);
  }

  private async request<M extends keyof CoreRequests>(
    method: M, params: CoreRequests[M][0], timeoutMs?: number, signal?: AbortSignal,
  ): Promise<CoreRequests[M][1]> {
    if (!this.peer) throw new LinkClosedError('not connected');
    return await this.peer.request(method, params, {
      ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(signal ? { signal } : {}),
    }) as CoreRequests[M][1];
  }

  /** 取一份资产的字节。 */
  asset(hash: string): Promise<Uint8Array> { return this.request('asset', { hash }); }

  /** 在本体那台机器上弹出路径选择框。 */
  pickPath(options: unknown, language: Language): Promise<string | null> { return this.request('pick-path', { options, language }); }

  // ── 现状 ──────────────────────────────────────────────────────────

  private live(): LinkLive {
    const { host, ctx } = this;
    if (!host || !ctx) throw new Error('World 没有挂载');
    return {
      cfg: JSON.parse(JSON.stringify(ctx.cfg)) as Record<string, unknown>,
      secrets: Object.fromEntries(this.decl.secrets.map((name) => [name, ctx.secret(name)])),
      facts: this.facts(host),
      caps: { cognition: host.cognition !== undefined },
    };
  }

  private facts(host: WorldHost): LinkFacts {
    let model: LinkFacts['model'];
    let contextWindow: number | null = null;
    const accepts: Record<string, boolean> = {};
    try {
      model = host.modelFacts.model();
      contextWindow = host.modelFacts.contextWindow() ?? null;
      for (const mime of this.mimes) accepts[mime] = host.modelFacts.accepts(mime);
    } catch (err) {
      model = { error: errorText(err) };
    }
    return { model, contextWindow, accepts };
  }

  private remember(live: LinkLive): void {
    this.last = {
      cfg: JSON.stringify(live.cfg), secrets: JSON.stringify(live.secrets), facts: JSON.stringify(live.facts), caps: JSON.stringify(live.caps),
    };
  }

  /** 配置、密钥、模型事实、可选能力变了的发给本体。 */
  private pushLive(): void {
    this.pushLanguages();
    if (!this.peer || !this.host || this.starting) return;
    const live = this.live();
    const before = this.last;
    this.remember(live);
    if (this.last.cfg !== before.cfg) this.note('config', { cfg: live.cfg });
    if (this.last.secrets !== before.secrets) this.note('secrets', { secrets: live.secrets });
    if (this.last.facts !== before.facts) this.note('facts', live.facts);
    if (this.last.caps !== before.caps) this.note('caps', live.caps);
  }

  private pushLanguages(): void {
    if (!this.peer) return;
    const since = Date.now() - LANGUAGE_IDLE_MS;
    for (const [language, at] of this.languages) if (at < since) this.languages.delete(language);
    const languages = [...this.languages.keys()].sort();
    const key = languages.join();
    if (key === this.lastLanguages) return;
    this.lastLanguages = key;
    this.note('languages', { languages });
  }

  // ── 本体发来的 ────────────────────────────────────────────────────

  onNote(method: keyof BodyNotes, params: unknown): void {
    type P<M extends keyof BodyNotes> = BodyNotes[M];
    switch (method) {
      case 'status': {
        const { web, tools, output } = params as P<'status'>;
        this.web = web;
        this.output = output;
        if (tools) this.tools = tools;
        return;
      }
      case 'log': {
        const { level, area, msg, atMs, ...rest } = params as P<'log'>;
        const target = area ? this.logger.child(area) : this.logger;
        target.emit(level, msg, { ...rest, ts: nowIso(this.options.timezone, new Date(atMs)) });
        return;
      }
      case 'want-mime': this.mimes.add((params as P<'want-mime'>).mime); this.pushLive(); return;
      case 'dropped': this.dropped += (params as P<'dropped'>).count; return;
      case 'stream-data': {
        const { conn, text } = params as P<'stream-data'>;
        this.streams.get(conn)?.send(text);
        return;
      }
      case 'stream-close': {
        const { conn, reason } = params as P<'stream-close'>;
        const socket = this.streams.get(conn);
        this.streams.delete(conn);
        socket?.close(reason);
        return;
      }
      default: // 认不出的通知忽略
    }
  }

  private mounted(): { host: WorldHost; ctx: WorldContext<WorldSection> } {
    if (!this.host || !this.ctx) throw new Error('World 没有启用');
    return { host: this.host, ctx: this.ctx };
  }

  async onRequest(method: keyof BodyRequests, params: unknown): Promise<unknown> {
    type P<M extends keyof BodyRequests> = BodyRequests[M][0];
    const { host, ctx } = this.mounted();
    const own = (event: EventEnvelope): boolean => event.source === this.decl.id;
    switch (method) {
      case 'store': return this.readOwn(host.store, params as P<'store'>);
      case 'blob': return host.blob((params as P<'blob'>).handle);
      case 'pending': {
        const found: EventEnvelope[] = [];
        await host.drainPendingEvents((event) => { if (own(event)) found.push(event); return false; });
        return found;
      }
      case 'take': {
        const cursors = new Set((params as P<'take'>).cursors);
        const taken = await host.drainPendingEvents((event) => own(event) && cursors.has(event.cursor));
        for (const event of taken) this.undelivered.delete(event.cursor);
        return taken;
      }
      case 'withdraw': {
        const { cursor } = params as P<'withdraw'>;
        const done = await host.withdrawPending?.(cursor) ?? false;
        if (done) this.undelivered.delete(cursor);
        return done;
      }
      case 'promote': {
        const { cursor, trigger } = params as P<'promote'>;
        return await host.promotePending?.(cursor, trigger) ?? false;
      }
      case 'cognition': return await host.cognition?.request((params as P<'cognition'>).req) ?? { error: '宿主没有后台思考能力' };
      case 'llm-stalls': return await host.llmStalls?.((params as P<'llm-stalls'>).withinMs) ?? 0;
      case 'restart': await ctx.restart(); return null;
      case 'refresh': this.tools = (params as P<'refresh'>).tools; await host.refreshPrefix?.(); return null;
      default: throw new Error(`unknown method ${String(method)}`);
    }
  }

  /** 只给本 World 来源的事件。 */
  private readOwn(store: EventStoreReader, { method, args }: BodyRequests['store'][0]): unknown {
    const source = this.decl.id;
    const mine = (events: readonly EventEnvelope[]): EventEnvelope[] => events.filter((event) => event.source === source);
    switch (method) {
      case 'latestCursor': return store.latestCursor();
      case 'get': {
        const event = store.get(args[0] as number);
        return event?.source === source ? event : null;
      }
      case 'range': return store.range({ ...args[0] as object, source });
      case 'around': return mine(store.around(args[0] as number, args[1] as number, args[2] as number));
      case 'grep': return store.grep({ ...args[0] as Parameters<EventStoreReader['grep']>[0], source })
        .map((hit) => ({ ...hit, events: mine(hit.events) }));
      default: throw new Error(`unknown store method ${String(method)}`);
    }
  }

  /** 按序处理可靠消息;重发来的已经处理过时把那次的回执再发一遍。 */
  onPush(frame: { seq: number; m: string; p: unknown; late?: true }): void {
    const { seq } = frame;
    if (frame.late && (frame.m === 'event' || frame.m === 'candidate')) this.replayed++;
    if (seq <= this.lastSeq) {
      const reply = this.replies.get(seq);
      if (reply) this.peer?.send({ t: 'done', seq, ...reply });
      return;
    }
    this.lastSeq = seq;
    this.pushes = this.pushes.then(async () => {
      let reply: { v?: unknown; e?: string };
      try {
        reply = { v: await this.apply(frame.m as keyof BodyPushes, frame.p, frame.late === true) };
      } catch (err) {
        reply = { e: errorText(err) };
      }
      this.replies.set(seq, reply);
      if (this.replies.size > OUTBOX_LIMIT) this.replies.delete(this.replies.keys().next().value!);
      this.peer?.send({ t: 'done', seq, ...reply });
    });
  }

  private async apply(method: keyof BodyPushes, params: unknown, late: boolean): Promise<unknown> {
    type P<M extends keyof BodyPushes> = BodyPushes[M][0];
    const { host, ctx } = this.mounted();
    const triggerOf = (trigger: TriggerMode | undefined): { trigger?: TriggerMode } => {
      const chosen = late ? calm(trigger) : trigger;
      return chosen ? { trigger: chosen } : {};
    };
    switch (method) {
      case 'event': {
        const { event, deliver, trigger } = params as P<'event'>;
        const envelope = await host.pushEvent({ ...event, source: this.decl.id }, { ...(deliver === undefined ? {} : { deliver }), ...triggerOf(trigger) });
        if (deliver !== false) this.undelivered.add(envelope.cursor);
        return envelope;
      }
      case 'candidate': {
        const { projector, trigger, ...spec } = params as P<'candidate'>;
        let project = this.projects.get(projector);
        if (!project) {
          project = (candidates) => this.request('project', {
            projector, candidates: candidates.map(({ project: _project, ...candidate }) => candidate),
          });
          this.projects.set(projector, project);
        }
        if (!host.pushCandidate) throw new Error('宿主没有候选投递能力');
        const envelopes = await host.pushCandidate({ ...spec, project }, triggerOf(trigger));
        for (const envelope of envelopes) this.undelivered.add(envelope.cursor);
        return envelopes;
      }
      case 'deferred': {
        const { token, trigger, ...event } = params as P<'deferred'>;
        host.pushDeferred({
          ...event,
          render: async () => {
            try { return await this.request('render', { token }, RENDER_TIMEOUT_MS); } catch { return null; }
          },
        }, triggerOf(trigger));
        return null;
      }
      case 'usage': {
        const { usage, opts } = params as P<'usage'>;
        host.reportUsage(usage, opts);
        return null;
      }
      case 'persist': ctx.persist((params as P<'persist'>).patch); return null;
      case 'store-secret': {
        const { name, value } = params as P<'store-secret'>;
        ctx.storeSecret(name, value);
        return null;
      }
      default: throw new Error(`unknown method ${String(method)}`);
    }
  }
}
