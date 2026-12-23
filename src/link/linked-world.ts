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
  contentHash, ENV_TIMEOUT_MS, OUTBOX_LIMIT, STOP_TIMEOUT_MS, WAKE_TIMEOUT_MS,
  type BodyNotes, type BodyPushes, type BodyRequests, type CoreNotes, type CoreRequests, type LinkDeclaration,
  type LinkDirs, type LinkFacts, type LinkLive, type LinkTool, type LinkToolReply,
} from './protocol.ts';
import { linkText } from './strings.ts';

/** 连着的时候多久比对一次配置、密钥、模型事实,变了就发;经 `sync()` 知道变了的当场发。 */
const LIVE_SAMPLE_MS = 1000;
/** 延迟事件渲染等本体的期限,短于主循环等它的 3 秒。 */
const RENDER_TIMEOUT_MS = 2500;
/** 断开这么久还没连回来才告诉 Persona:手机切一下后台、Hub 重启都在这之内。 */
const DISCONNECT_NOTICE_MS = 5000;
/** 只为面板起来的本体,最后一次用过之后再留这么久。 */
const BORROW_MS = 5 * 60_000;
/** 下拉选项等本体的期限:页面在等着画。 */
const OPTIONS_TIMEOUT_MS = 10_000;
/** 这么久没有页面按某种语言来读,就不再请本体算那种语言的状态。 */
const LANGUAGE_IDLE_MS = 30_000;
/** 启动时就告诉本体收不收的附件类型;别的由它问。 */
const COMMON_MIMES = [
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'audio/wav', 'audio/mpeg', 'video/mp4', 'application/pdf',
];

/** 在 Core 这台机器上起停本体的一方。别处的本体由那边起,没有这个。 */
export interface BodySupervisor {
  /** 起本体并等它连上(`LinkedWorld.attach` 被调用过)。 */
  start(dirs: LinkDirs): Promise<void>;
  /** 本体的 World 停好之后收掉它的进程。 */
  stop(): Promise<void>;
}

export interface LinkedWorldOptions {
  decl: LinkDeclaration;
  /** 存提示词模板的目录。 */
  dir: string;
  /** 部署配置的语言;给模型看的回执用它。 */
  language(): Language;
  botName(): string;
  timezone: string;
  /** 本体所在的机器叫什么;与 Core 同机时缺省,这时连着不另点一盏灯。 */
  place?: () => string;
  supervisor?: BodySupervisor;
  /** World 没挂着时日志落在这里。 */
  log(): Logger;
  lifecycle(event: WorldLifecycleEvent): void;
  /** 别处的本体上次报的工具表与环境提示词变量;Core 重启后到它连回来之前用它们,前缀和重启前一样。 */
  known?: KnownState;
  /** 上面那两样变了,存下来。 */
  remember?(state: KnownState): void;
}

export interface KnownState { tools: LinkTool[]; env: Record<string, string> | null }

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** 断线期间攒下的事件补发时不打断 bot 正在做的事。 */
function calm(trigger: TriggerMode | undefined): TriggerMode | undefined {
  return trigger === 'preempt' || trigger === 'interrupt' ? 'flush' : trigger;
}

export class LinkedWorld {
  decl: LinkDeclaration;
  private tools: LinkTool[];
  /** 模板正文写成文件之后的提示词文档;第一次读到时才写。 */
  private promptDocs: Partial<Record<Language, PromptDocDecl[]>> | null = null;

  /** World 挂着时才有。 */
  private host: WorldHost | null = null;
  /** 装配层最近一次造实例时给的句柄;没启用时面板也用得到它。 */
  private ctx: WorldContext<WorldSection> | null = null;
  private peer: LinkPeer | null = null;
  /** 替没在跑的本体占着位置的那条连接(`LinkHello.asleep`)。 */
  private sleeper: LinkPeer | null = null;
  private startError: string | null = null;
  private starting = false;
  /** 正在请人把本体起起来。 */
  private arriving: Promise<void> | null = null;
  private borrowTimer: ReturnType<typeof setTimeout> | null = null;
  private parting = false;
  /** `start()` 进行中:本体接上之后由它启动 World。 */
  private startPending = false;
  private resuming = false;

  /** 本体这次运行的 id 与它的可靠消息的去重记录。 */
  private instance = '';
  /** 最近一次启动 World 时是哪次运行。 */
  private startedInstance = '';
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
  /** 存着的 `KnownState`。 */
  private kept: string;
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
    this.tools = options.known?.tools ?? options.decl.tools;
    this.lastEnv = options.known?.env ?? null;
    this.kept = JSON.stringify([this.tools, this.lastEnv]);
  }

  get id(): string { return this.decl.id; }
  /** 本体连着,或者那边有人随时能把它起起来。 */
  get connected(): boolean { return this.peer !== null || this.sleeper !== null || this.options.supervisor !== undefined; }
  /** 这个 Core 进程里启动过它。 */
  get ran(): boolean { return this.startedInstance !== ''; }
  /** World 挂着,或者正在挂上。 */
  get mountedNow(): boolean { return this.host !== null; }
  /** 本体与 Core 不在同一台机器。 */
  get remote(): boolean { return this.options.supervisor === undefined; }
  private get place(): string { return this.options.place?.() ?? linkText(this.options.language()).thisMachine; }

  /** 换成新的一份声明;装配层随后重建前缀才到模型。 */
  redeclare(decl: LinkDeclaration): void {
    this.decl = decl;
    this.tools = decl.tools;
    this.keep();
    this.web = {};
    this.promptDocs = null;
  }

  /** 模板正文存成文件:前缀和提示词编辑页都按路径读。文件名带内容标识,改了就是新文件。 */
  private promptDocsIn(language: Language): PromptDocDecl[] {
    const docs = this.promptDocs ??= this.writePromptDocs();
    return docs[language] ?? docs[fallbackLanguage(language)] ?? [];
  }

  private writePromptDocs(): Partial<Record<Language, PromptDocDecl[]>> {
    const out: Partial<Record<Language, PromptDocDecl[]>> = {};
    const dir = join(this.options.dir, 'prompts', this.decl.id);
    for (const [language, ui] of Object.entries(this.decl.webUi) as Array<[Language, LinkDeclaration['webUi']['zh']]>) {
      if (!ui.promptDocs?.length) continue;
      mkdirSync(dir, { recursive: true });
      out[language] = ui.promptDocs.map(({ content, ...doc }) => {
        const path = join(dir, `${contentHash(content)}.md`);
        writeFileSync(path, content);
        return { ...doc, path };
      });
    }
    return out;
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

  /** 自己的配置组里用到的 `x-options`。 */
  private get optionKinds(): Set<unknown> {
    return new Set((this.decl.webUi.zh.config ?? []).flatMap((group) => Object.values(group.schema?.properties ?? {}).map((property) => property['x-options'])));
  }

  private async optionsOf(kind: string, language: Language): Promise<Array<{ value: string; label: string }>> {
    if (!this.connected || !this.optionKinds.has(kind)) return [];
    try {
      return await (await this.reach(language)).request('options', { kind, language }, { timeoutMs: OPTIONS_TIMEOUT_MS }) as Array<{ value: string; label: string }>;
    } catch (err) {
      this.logger.warn('选项没有取到', { kind, err });
      return [];
    }
  }

  // ── 装配层拿到的实例 ──────────────────────────────────────────────

  private instanceFor(ctx: WorldContext<WorldSection>): World {
    this.ctx = ctx;
    const has = (hook: LinkDeclaration['hooks'][number]): boolean => this.decl.hooks.includes(hook);
    return {
      id: this.decl.id,
      envPromptVars: () => this.envPromptVars(),
      tools: () => this.tools.map((tool): ToolDef => ({ ...tool, handler: (args, call) => this.callTool(tool.name, args, call) })),
      webUi: (language = this.options.language()) => this.webUi(language),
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
    this.startPending = true;
    try {
      if (this.connected) await this.bringUp();
      if (this.peer) await this.startBody();
    } catch (err) {
      this.host = null;
      await this.release().catch(() => undefined);
      throw err;
    } finally {
      this.startPending = false;
    }
  }

  /** 随后就要启动:先把进程起着。Core 逐个启动 World,几个本体的冷启动这样是同时进行的;失败由 `start()` 那次报。 */
  prewarm(): void { this.bringUp().catch(() => undefined); }

  /** 本体没在跑时请起它的一方起来,等它接上。别处的机器没连着时抛错。 */
  private bringUp(): Promise<void> {
    if (this.peer) return Promise.resolve();
    return this.arriving ??= (async () => {
      const { supervisor } = this.options;
      if (supervisor) await supervisor.start(this.dirs());
      else await this.wake();
    })().finally(() => { this.arriving = null; });
  }

  private async wake(): Promise<void> {
    const { sleeper } = this;
    if (!sleeper) throw new LinkClosedError(linkText(this.options.language()).offlinePanel(this.place));
    try {
      await sleeper.request('wake', {}, { timeoutMs: WAKE_TIMEOUT_MS });
    } catch (err) {
      // 本体接上时占位的那条被顶掉,这个请求以断开收场
      if (!this.peer) throw err;
    }
    if (!this.peer) throw new LinkClosedError(linkText(this.options.language()).offlinePanel(this.place));
  }

  /** 接上的本体没有要启动的 World,也没有面板在等它:可以退出了。 */
  dismiss(): void { if (this.remote && !this.host && !this.arriving && !this.borrowTimer) this.note('idle', {}); }

  /** 不再需要本体的进程。别处 App 自己的本体不理会这一条。 */
  private async release(): Promise<void> {
    if (this.borrowTimer) clearTimeout(this.borrowTimer);
    this.borrowTimer = null;
    if (this.options.supervisor) await this.options.supervisor.stop();
    else if (!this.parting) this.note('idle', {});
  }

  /** 面板与动态选项用的本体:没启用时临时起来,过一阵没人用就收掉。 */
  private async reach(language: Language): Promise<LinkPeer> {
    if (!this.connected) throw this.offline(language);
    await this.bringUp();
    this.pushLive();
    if (!this.host) this.borrow();
    return this.peer!;
  }

  private borrow(): void {
    if (this.borrowTimer) clearTimeout(this.borrowTimer);
    this.borrowTimer = setTimeout(() => {
      this.borrowTimer = null;
      if (this.host || !this.peer) return;
      if (this.streams.size) { this.borrow(); return; }
      void this.release().catch((err: unknown) => this.logger.warn('本体的进程没有收掉', { err }));
    }, BORROW_MS);
    this.borrowTimer.unref?.();
  }

  private offline(language: Language): Error { return new Error(linkText(language).offlinePanel(this.place)); }

  /** 工具表或环境段变了就存一份。 */
  private keep(): void {
    const state: KnownState = { tools: this.tools, env: this.lastEnv };
    const text = JSON.stringify([state.tools, state.env]);
    if (text === this.kept) return;
    this.kept = text;
    this.options.remember?.(state);
  }

  /** 启动本体的 World,回它的工具表变没变。 */
  private async startBody(): Promise<boolean> {
    if (!this.host) return false;
    this.starting = true;
    try {
      const live = this.live();
      this.remember(live);
      this.startedInstance = this.instance;
      const { tools } = await this.request('start', { ...live, timezone: this.options.timezone });
      this.startError = null;
      const changed = JSON.stringify(tools) !== JSON.stringify(this.tools);
      this.tools = tools;
      this.keep();
      this.note('state', { ...live, phase: this.phase, pending: [...this.undelivered] });
      return changed;
    } finally {
      this.starting = false;
    }
  }

  private dirs(): LinkDirs {
    const { botDir, packageDir, dataDir, repoRoot } = this.ctx!;
    return { botDir, packageDir, dataDir, repoRoot };
  }

  /**
   * Core 要关机了:别处的本体不停,现在就断开,它自己等 Core 回来;断开之后它推的事件攒着补发,不会落在已经停了 World 的 Core 上。
   */
  part(): void {
    if (!this.remote) return;
    this.parting = true;
    this.peer?.close('Core is shutting down');
    this.sleeper?.close('Core is shutting down');
  }

  private async stop(): Promise<void> {
    this.cancelNotice();
    try {
      if (this.peer && !this.parting) {
        const out = await this.request('stop', { languages: ['zh', 'en', this.options.language()] }, STOP_TIMEOUT_MS);
        this.checks = out?.checks ?? null;
        // World 停下时推的几条排在回执前面到,处理完再摘掉宿主
        await this.pushes;
      }
    } finally {
      this.host = null;
      this.output = false;
      await this.release();
    }
  }

  private shutdownChecks(language: Language): readonly ShutdownExternalCheck[] {
    const checks = this.checks?.[language] ?? this.checks?.[fallbackLanguage(language)];
    if (!checks) throw new Error(`「${this.decl.label}」没有交回核验结果`);
    return checks;
  }

  private async envPromptVars(): Promise<Record<string, string> | null> {
    const ready = this.peer !== null && !this.starting && this.startError === null;
    this.envMissing = !ready && this.lastEnv === null;
    if (!ready) return this.lastEnv;
    this.pushLive();
    try {
      this.lastEnv = await this.request('env', {}, ENV_TIMEOUT_MS);
      this.keep();
    } catch (err) {
      // 本体自己抛的错照进程内的样子处理:这个 World 读取失败
      if (err instanceof LinkRemoteError) throw err;
    }
    return this.lastEnv;
  }

  private async callTool(name: string, args: Record<string, unknown>, call: ToolCallContext): Promise<string | ToolOutcome> {
    const t = linkText(this.options.language());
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
    // 断开之后它上次报的灯和徽标都不作数了;存储占用还是那么多
    const now = this.peer ? live : {};
    const lamp = this.startError ? { state: 'error' as const, hint: t.lampStartFailed(this.startError) }
      : this.starting || this.arriving ? { state: 'loading' as const, hint: t.lampStarting }
        : this.peer ? { state: 'online' as const, hint: t.lampOnline(this.place) }
          : this.connected ? { state: 'offline' as const, hint: t.lampAsleep(this.place) }
            : { state: 'offline' as const, hint: t.lampOffline(this.place) };
    const { promptDocs: _docs, storage, invoke, stream, ...rest } = decl;
    return {
      ...rest,
      // 同机的本体连着、或者只是没启用时,跑在自己的进程里是实现方式,不用告诉使用者
      lamps: [...(this.options.place || lamp.state === 'error' || lamp.state === 'loading' || (this.host && !this.peer) ? [{ label: t.lamp, ...lamp }] : []), ...now.lamps ?? []],
      ...(now.badges ? { badges: now.badges } : {}),
      ...(now.links ? { links: now.links } : {}),
      promptDocs: this.promptDocsIn(language),
      ...(storage ? {
        storage: storage.map((part) => ({
          ...part,
          stat: () => live.storage?.[part.key] ?? '',
          clear: async () => (await this.reach(language)).request('storage-clear', { key: part.key, language }) as Promise<string>,
        })),
      } : {}),
      ...(invoke ? {
        invoke: async (panel: string, method: string, args: unknown[]) =>
          (await this.reach(language)).request('panel', { panel, method, args, language }),
      } : {}),
      ...(stream ? { stream: (panel: string, socket: WorldStreamSocket) => this.openStream(panel, socket, language) } : {}),
    };
  }

  private openStream(panel: string, socket: WorldStreamSocket, language: Language): void {
    const conn = this.nextConn++;
    // 本体起来之前页面发来的先攒着
    let early: string[] | null = [];
    let closed = false;
    socket.onMessage((text) => { if (early) early.push(text); else this.note('stream-data', { conn, text }); });
    socket.onClose(() => { closed = true; if (this.streams.delete(conn)) this.note('stream-close', { conn }); });
    this.reach(language).then(() => {
      if (closed) return;
      this.streams.set(conn, socket);
      this.note('stream-open', { conn, panel, language });
      for (const text of early!) this.note('stream-data', { conn, text });
      early = null;
    }, (err: unknown) => socket.close(errorText(err)));
  }

  // ── 连接 ──────────────────────────────────────────────────────────

  /**
   * 接上一条握过手的连接;旧的那条由调用方先关掉。World 挂着时随即(重新)启动本体,本体已经在跑时那一步
   * 只更新它手上的现状。`held` 时不启动:装配层随后要(重新)挂上这个 World,由那一步启动。`asleep` 时这条连接只替本体占着位置。
   */
  attach(peer: LinkPeer, instance: string, { held = false, asleep = false } = {}): void {
    if (asleep) {
      this.sleeper = peer;
      if (!held) this.resume();
      return;
    }
    this.sleeper = null;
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
    if (!held) this.resume();
  }

  /** World 挂着,那边(又)能用了:把它接着跑起来。 */
  private resume(): void {
    if (!this.host || this.startPending || this.resuming) return;
    this.resuming = true;
    const before = this.startedInstance;
    void (async () => {
      for (;;) {
        try {
          await this.bringUp();
          return await this.startBody();
        } catch (err) {
          // 启动途中断了、又接上了新的一条
          if (!(err instanceof LinkClosedError && this.host && this.peer)) throw err;
        }
      }
    })().finally(() => { this.resuming = false; }).then(
      async (toolsChanged) => {
        // 前缀是在本体不在时建的,没有它的环境段,或者工具表是旧的
        if (this.envMissing || toolsChanged) await this.host?.refreshPrefix?.();
        if (this.noticed) this.reportReconnected();
        else if (before && before !== this.startedInstance) this.options.lifecycle({ kind: 'restarted', id: this.decl.id, label: this.decl.label });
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
    if (this.sleeper === peer) this.sleeper = null;
    if (this.peer !== peer) return;
    this.peer = null;
    if (this.sampler) clearInterval(this.sampler);
    this.sampler = null;
    this.output = false;
    const streams = [...this.streams.values()];
    this.streams.clear();
    for (const socket of streams) socket.close(linkText(this.options.language()).offlinePanel(this.place));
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

  private get logger(): Logger { return this.host?.log ?? this.options.log(); }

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
  async asset(hash: string): Promise<Uint8Array> { return await this.either().request('asset', { hash }) as Uint8Array; }

  /** 在本体那台机器上弹出路径选择框。 */
  async pickPath(options: unknown, language: Language): Promise<string | null> {
    return await this.either().request('pick-path', { options, language }) as string | null;
  }

  /** 占位的那条也答得了的请求用它发。 */
  private either(): LinkPeer {
    const peer = this.peer ?? this.sleeper;
    if (!peer) throw this.offline(this.options.language());
    return peer;
  }

  // ── 现状 ──────────────────────────────────────────────────────────

  private live(): LinkLive {
    const { host } = this;
    if (!host) throw new Error('World 没有挂载');
    return {
      ...this.settings(),
      facts: this.facts(host),
      caps: { cognition: host.cognition !== undefined },
    };
  }

  private settings(): Pick<LinkLive, 'cfg' | 'secrets'> {
    const ctx = this.ctx!;
    return {
      cfg: JSON.parse(JSON.stringify(ctx.cfg)) as Record<string, unknown>,
      secrets: Object.fromEntries(this.decl.secrets.map((name) => [name, ctx.secret(name)])),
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
    return { model, contextWindow, accepts, botName: this.options.botName(), language: this.options.language(), paused: host.paused?.() ?? false };
  }

  private remember(live: Partial<LinkLive>): void {
    for (const [key, value] of Object.entries(live)) this.last[key as keyof LinkLive] = JSON.stringify(value);
  }

  /** Core 那边刚改了配置或状态:现在就比对一次。 */
  sync(): void { this.pushLive(); }

  /** 配置、密钥、模型事实、可选能力变了的发给本体;World 没挂着时只有前两样。 */
  private pushLive(): void {
    this.pushLanguages();
    if (!this.peer || !this.ctx || this.starting) return;
    const live: Partial<LinkLive> = this.host ? this.live() : this.settings();
    const before = { ...this.last };
    this.remember(live);
    const changed = (key: keyof LinkLive): boolean => live[key] !== undefined && this.last[key] !== before[key];
    if (changed('cfg')) this.note('config', { cfg: live.cfg! });
    if (changed('secrets')) this.note('secrets', { secrets: live.secrets! });
    if (changed('facts')) this.note('facts', live.facts!);
    if (changed('caps')) this.note('caps', live.caps!);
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
        if (tools) { this.tools = tools; this.keep(); }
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

  private mounted(): WorldHost {
    if (!this.host) throw new Error('World 没有启用');
    return this.host;
  }

  async onRequest(method: keyof BodyRequests, params: unknown): Promise<unknown> {
    type P<M extends keyof BodyRequests> = BodyRequests[M][0];
    if (method === 'restart') { await this.ctx!.restart(); return null; }
    const host = this.mounted();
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
      case 'refresh': this.tools = (params as P<'refresh'>).tools; this.keep(); await host.refreshPrefix?.(); return null;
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
    // 这两样面板在 World 没启用时也会用
    if (method === 'persist') { this.ctx!.persist((params as P<'persist'>).patch); return null; }
    if (method === 'store-secret') {
      const { name, value } = params as P<'store-secret'>;
      this.ctx!.storeSecret(name, value);
      return null;
    }
    const host = this.mounted();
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
      default: throw new Error(`unknown method ${String(method)}`);
    }
  }
}
