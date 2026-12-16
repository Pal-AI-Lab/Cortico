/**
 * 主进程里的 World 代理基类:World 本体跑在引擎子进程(`child.ts`),这里实现 `World` 接口,
 * 管子进程的启动、初始化、退出与重启,转发工具、面板、存储清除和延迟渲染请求,代子进程调用宿主,
 * 并每秒把配置和可选宿主能力的现状推给子进程。
 *
 * 子类给出这个 World 的静态声明(工具表、`webUi()` 里不随运行状态变的部分、环境提示词变量);
 * 随状态变的灯、徽标、链接和存储占用由子进程推上来,在这里缓存。
 */
import { fork, type ChildProcess } from 'node:child_process';
import { emitLogNote, logChildStdio } from '../core/ipc-logger.ts';
import { SYSTEM_TIMEZONE } from '../core/util.ts';
import { baseLanguage, type Language } from '../core/language.ts';
import { childExecArgv } from '../extensions/runtime.ts';
import type {
  CandidateProjector, IncompleteTurnContext, ShutdownExternalCheck, StoragePart, ToolDef, ToolOutcome,
  World, WorldHost, WorldStreamSocket, WorldWebUiDecl,
} from '../core/types.ts';
import {
  blobsFromIpc, withBlobInputs,
  type ChildToMain, type EngineCast, type EngineInit, type EngineNote, type EngineRequest, type EngineStatusDecl,
  type FactRead, type HostRequest, type IpcProjection, type IpcToolOutcome, type IpcToolReply,
  type ModelFactsSnapshot, type ShutdownChecks, type StorageStat,
} from './ipc.ts';

const CONFIG_SAMPLE_MS = 1000;
const RESTART_DELAY_MS = 3000;
/** Windows STATUS_CONTROL_C_EXIT。 */
const CONSOLE_KILL_EXIT_CODE = 3221225786;
/** 延迟事件渲染的 RPC 超时须短于主循环的 3 秒等待上限。 */
const DEFERRED_RENDER_TIMEOUT_MS = 2500;
const SHUTDOWN_TIMEOUT_MS = 15_000;
const EXIT_WAIT_MS = 5000;

/** 各类请求等子进程回执的期限;缺省不设期限,只在子进程退出时失败。 */
export interface EngineTimeouts {
  toolMs?: number;
  panelMs?: number;
  /** 初始化确认只表示请求已受理。 */
  initMs?: number;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

/** 子进程发来的工具回执:base64 图片还原成字节。 */
function ipcToolOutcome(out: string | IpcToolOutcome): string | ToolOutcome {
  if (typeof out === 'string' || !out.blobs) return out as string | ToolOutcome;
  return { ...out, blobs: blobsFromIpc(out.blobs) };
}

function readFact<T>(read: () => T): FactRead<T> {
  try {
    return { value: read() };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** 子进程回执里的失败:请求到了子进程,是那边的代码抛的错。 */
export class EngineRemoteError extends Error {}

function waitExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export interface EngineProxyOptions<S> {
  /** `worlds.<id>` 的活引用;每秒比对一次,变了整段发给子进程。 */
  cfg: S;
  timezone?: string;
  /** 子进程 World 读写的密钥。名字要事先声明;现值随配置一起比对,变了整表发给子进程。 */
  secrets?: {
    names: readonly string[];
    read(name: string): string;
    store(name: string, value: string): void;
  };
  /** 子进程 World 会经 `modelFacts.accepts` 问的 MIME;没列的在子进程里问会抛错。 */
  acceptsMimes?: readonly string[];
  /** 子进程 World 写回配置段。 */
  persist?(patch: Record<string, unknown>): void;
  /** 子进程 World 请求装配层重启自己。 */
  restart?(): Promise<void>;
}

export abstract class EngineProxy<S, Init extends EngineInit<S>, State = undefined> implements World {
  abstract readonly id: string;

  /** 日志和报错里称呼这个引擎的名字。 */
  protected abstract readonly label: string;
  /** 子进程入口文件的路径。 */
  protected abstract readonly entry: string;
  /** 追加在框架加载器参数之后的 Node 参数。 */
  protected readonly execArgv: readonly string[] = [];
  protected readonly timeouts: EngineTimeouts = {};

  protected host: WorldHost | null = null;
  /** 子进程最近一次推上来的自有数据;子进程没起或还没报状态时为 null。 */
  protected state: State | null = null;

  private child: ChildProcess | null = null;
  private ready = false;
  private stopping = false;
  private nextReqId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private declCache: Partial<Record<Language, EngineStatusDecl>> = {};
  private storageCache: Partial<Record<Language, StorageStat[]>> = {};
  private lastConfigJson = '';
  private lastSecretsJson = '';
  private lastFactsJson = '';
  private lastCaps: boolean | null = null;
  /** 子进程登记号 → 交给 Core 的投影函数;同一个号始终是同一个函数,Core 按函数身份给候选分组。 */
  private readonly projectors = new Map<number, CandidateProjector>();
  private nextStreamId = 1;
  private readonly streams = new Map<number, WorldStreamSocket>();
  /** 最近一次关机回执里的核验结果。 */
  private shutdownChecks: ShutdownChecks | null = null;
  private stopError: Error | null = null;
  private configTimer: ReturnType<typeof setInterval> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly retiring = new WeakMap<ChildProcess, Promise<void>>();

  constructor(protected readonly engineOptions: EngineProxyOptions<S>) {}

  /** 这次启动交给子进程的一次性参数;`cfg` 用 `snapshot` 传进来的那份。 */
  protected abstract init(cfg: S): Init;

  abstract envPromptVars(): Record<string, string> | null | Promise<Record<string, string> | null>;
  abstract tools(): ToolDef[];
  abstract webUi(language?: Language): WorldWebUiDecl;

  /** 子进程意外退出、已排好重启时调用;World 在这里决定要不要告诉模型。 */
  protected onCrash(): void {}

  /** 子进程完成初始化时调用,首次启动和崩溃后重启都算。 */
  protected onReady(): void {}

  /** 为 true 时,子进程里 World 的 `stop()` 抛的错由代理的 `stop()` 再抛出,Core 记为这个 World 停止失败。 */
  protected readonly surfaceStopErrors: boolean = false;

  /** 子进程发来认知请求时宿主已没有这项能力,回给它的 error。 */
  protected cognitionAbsent(): string {
    return '宿主没有后台思考能力';
  }

  /** 子进程是否已 fork(含启动中)。 */
  protected get engineForked(): boolean {
    return this.child !== null;
  }

  /** 子进程连着并已完成初始化。 */
  protected get engineReady(): boolean {
    return this.ready && !!this.child?.connected;
  }

  /** 子进程按这种界面语言报上来的灯、徽标、链接;没有这种语言时读它的基础语言。 */
  protected statusDecl(language: Language): EngineStatusDecl | undefined {
    return this.declCache[language] ?? this.declCache[baseLanguage(language)];
  }

  /** 子进程按这种界面语言报上来的存储占用;没报过时为 undefined。 */
  protected storageStat(key: string, language: Language): string | undefined {
    const stats = this.storageCache[language] ?? this.storageCache[baseLanguage(language)];
    return stats?.find((s) => s.key === key)?.stat;
  }

  /**
   * 按声明生成工具表:调用转给子进程。没拿到工具回执时回 `failed` 给出的回执;`thrown` 为 true
   * 表示工具在子进程里抛了错,否则是子进程不可用或超时。
   */
  protected proxiedTools(
    decls: ReadonlyArray<Omit<ToolDef, 'handler'>>,
    failed: (name: string, message: string, thrown: boolean) => string | ToolOutcome,
  ): ToolDef[] {
    return decls.map((decl) => ({
      ...decl,
      handler: async (args, ctx) => {
        try {
          this.pushConfigIfChanged();
          const reply = (await this.rpc(
            {
              kind: 'tool', name: decl.name, args, role: ctx.role,
              callId: ctx.callId ?? null,
              round: ctx.round ?? null,
            },
            this.timeouts.toolMs,
          )) as IpcToolReply;
          if (reply.queued?.length) ctx.queueExternalEvents?.(reply.queued);
          return ipcToolOutcome(reply.out);
        } catch (err) {
          return failed(decl.name, err instanceof Error ? err.message : String(err), err instanceof EngineRemoteError);
        }
      },
    }));
  }

  /** 面板调用转给子进程。先投最新配置,让这次调用看到刚写入的值。 */
  protected panelCall(panel: string, method: string, args: unknown[], language: Language): Promise<unknown> {
    this.pushConfigIfChanged();
    return this.rpc({ kind: 'panel', panel, method, args, language }, this.timeouts.panelMs);
  }

  /** 把一轮结束的通知转给子进程 World 的 `onTurnEnded`。 */
  protected castTurnEnded(context?: IncompleteTurnContext): void {
    this.cast({ kind: 'turn-ended', ...(context ? { context } : {}) });
  }

  /**
   * 把一条面板推送连接接到子进程 World 的 `webUi().stream` 上。子进程退出时这些连接被关掉,
   * 由对端重连。
   */
  protected bridgeStream(panel: string, socket: WorldStreamSocket, language: Language): void {
    const stream = this.nextStreamId++;
    this.streams.set(stream, socket);
    socket.onMessage((text) => {
      this.pushConfigIfChanged();
      this.cast({ kind: 'stream-message', stream, text });
    });
    socket.onClose(() => {
      if (this.streams.delete(stream)) this.cast({ kind: 'stream-closed', stream });
    });
    this.cast({ kind: 'stream-open', stream, panel, language });
  }

  /** 最近一次停止时子进程给出的关机核验结果;没停过或 World 没有这个成员时为 null。 */
  protected shutdownChecksIn(language: Language): readonly ShutdownExternalCheck[] | null {
    const checks = this.shutdownChecks;
    return checks ? checks[language] ?? checks[baseLanguage(language)] ?? null : null;
  }

  /** 子进程在线时经它清除存储;启动中拒绝。子进程没起时返回 null,由调用方自己处理。 */
  protected async clearStorage(key: string, language: Language): Promise<string | null> {
    if (!this.child?.connected) return null;
    if (!this.ready) throw new Error('引擎子进程正在启动,稍后再清');
    return String(await this.rpc({ kind: 'storage-clear', key, language }, this.timeouts.toolMs));
  }

  /** 给一份存储声明配上 `stat` 与 `clear`:子进程在线时读它报的占用、经它清除,否则用 `offline`。 */
  protected storagePart(
    decl: Omit<StoragePart, 'stat' | 'clear'>,
    language: Language,
    offline: { stat(): string; clear(): string | Promise<string> },
  ): StoragePart {
    return {
      ...decl,
      stat: () => this.storageStat(decl.key, language) ?? offline.stat(),
      clear: async () => (await this.clearStorage(decl.key, language)) ?? offline.clear(),
    };
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    this.stopping = false;
    await this.spawn();
    this.configTimer = setInterval(() => this.pushConfigIfChanged(), CONFIG_SAMPLE_MS);
    this.configTimer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (this.configTimer) clearInterval(this.configTimer);
    this.configTimer = null;
    const child = this.child;
    this.stopError = null;
    if (child) await this.retireChild(child);
    this.host = null;
    const err = this.stopError;
    this.stopError = null;
    if (err && this.surfaceStopErrors) throw err;
  }

  private retireChild(child: ChildProcess): Promise<void> {
    const pending = this.retiring.get(child);
    if (pending) return pending;
    const work = Promise.resolve().then(async () => {
      try {
        this.shutdownChecks = (await this.rpc({ kind: 'shutdown' }, SHUTDOWN_TIMEOUT_MS)) as ShutdownChecks | null;
      } catch (err) {
        /** shutdown RPC 超时后终止子进程;World 的 stop() 抛的错留给 stop() 处理。 */
        if (err instanceof EngineRemoteError) this.stopError = err;
      }
      await waitExit(child, EXIT_WAIT_MS);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await waitExit(child, EXIT_WAIT_MS);
      }
      if (child.exitCode === null && child.signalCode === null) throw new Error(`${this.label} 旧引擎尚未退出，不能启动另一个引擎`);
      if (this.child === child) this.teardownChild();
    });
    this.retiring.set(child, work);
    return work;
  }

  private async spawn(): Promise<void> {
    if (this.child) throw new Error(`${this.label} 已有受管引擎，需等待它退出`);
    const child = fork(this.entry, [], {
      execArgv: [...childExecArgv(), ...this.execArgv],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    this.child = child;
    if (this.host) logChildStdio(child, this.host.log);
    child.on('message', (msg) => { if (this.child === child) this.onMessage(msg as ChildToMain<State>); });
    child.on('exit', (code) => this.onExit(child, code));
    child.on('error', (err) => this.host?.log.error(`${this.label} 引擎子进程出错`, { err: String(err) }));
    this.lastConfigJson = JSON.stringify(this.engineOptions.cfg);
    const secrets = this.readSecrets();
    this.lastSecretsJson = JSON.stringify(secrets);
    const facts = this.readModelFacts();
    this.lastFactsJson = JSON.stringify(facts);
    const init = this.init(JSON.parse(this.lastConfigJson) as S);
    await this.rpc(
      { kind: 'init', init: { ...init, ...(secrets ? { secrets } : {}), ...(facts ? { facts } : {}) } },
      this.timeouts.initMs,
    ).catch(async (err: unknown) => {
      if (this.child === child) await this.retireChild(child);
      throw err;
    });
    if (this.child !== child || this.stopping) throw new Error(`${this.label} 引擎初始化期间已停止`);
    this.ready = true;
    this.lastCaps = null;
    this.pushCapsIfChanged();
    this.onReady();
    this.host?.log.info(`${this.label} 引擎子进程已就绪 pid=${child.pid}`);
  }

  private teardownChild(): void {
    this.child = null;
    this.ready = false;
    this.declCache = {};
    this.storageCache = {};
    this.state = null;
    this.projectors.clear();
    const streams = [...this.streams.values()];
    this.streams.clear();
    for (const socket of streams) socket.close();
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new Error(`${this.label} 引擎子进程已退出`));
    }
    this.pending.clear();
  }

  private onExit(child: ChildProcess, code: number | null): void {
    if (this.child !== child) return;
    const wasStopping = this.stopping;
    this.teardownChild();
    if (wasStopping || this.retiring.has(child)) return;
    if (code === CONSOLE_KILL_EXIT_CODE) {
      this.host?.log.warn(`${this.label} 引擎子进程收到 0xC000013A 退出状态，宿主退出`);
      if (process.listenerCount('SIGINT') > 0) process.emit('SIGINT');
      else process.exit(0);
      return;
    }
    this.host?.log.error(`${this.label} 引擎子进程意外退出(code=${code}),${RESTART_DELAY_MS / 1000}s 后重启`);
    this.onCrash();
    this.scheduleRestart();
  }

  private scheduleRestart(): void {
    if (this.restartTimer || this.stopping) return;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.stopping) return;
      void this.spawn().catch((err: unknown) => {
        const retry = !this.child;
        this.host?.log.error(`${this.label} 引擎子进程重启失败,${retry ? '继续重试' : '旧引擎没有退出,不再重启'}`, { err: String(err) });
        if (retry) this.scheduleRestart();
      });
    }, RESTART_DELAY_MS);
    this.restartTimer.unref?.();
  }

  private onMessage(msg: ChildToMain<State>): void {
    if (msg.t === 'rep') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (p.timer) clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.value);
      else p.reject(new EngineRemoteError(msg.error ?? '子进程报错'));
      return;
    }
    if (msg.t === 'hreq') {
      void this.onHostRequest(msg.id, msg.req);
      return;
    }
    this.onNote(msg.note);
  }

  private async onHostRequest(id: number, req: HostRequest): Promise<void> {
    const child = this.child;
    try {
      const host = this.host;
      if (!host) throw new Error('宿主未接线');
      let value: unknown;
      if (req.kind === 'push') {
        value = await host.pushEvent(withBlobInputs(req.evt), req.opts);
      } else if (req.kind === 'push-candidate') {
        if (!host.pushCandidate) throw new Error('宿主没有候选投递能力');
        value = await host.pushCandidate(
          {
            sourceEvents: req.sourceEvents.map((event) => withBlobInputs(event)),
            gateText: req.gateText,
            value: req.value,
            project: this.projectorFor(req.projector),
            ...(req.origin ? { origin: req.origin } : {}),
          },
          req.trigger ? { trigger: req.trigger } : undefined,
        );
      } else if (req.kind === 'store') {
        value = (host.store[req.method] as (...args: unknown[]) => unknown)(...req.args) ?? null;
      } else if (req.kind === 'blob') {
        const blob = host.blob(req.handle);
        value = blob ? { b64: Buffer.from(blob.bytes).toString('base64'), mime: blob.mime } : null;
      } else if (req.kind === 'drain') {
        value = await host.drainPendingEvents((e) => e.source === this.id);
      } else if (req.kind === 'cognition') {
        /** 能力按当前 getter 读取，跨进程只发送白名单字段。 */
        const port = host.cognition;
        value = port
          ? await port.request(req.req)
          : { error: this.cognitionAbsent() };
      } else if (req.kind === 'restart') {
        const restart = this.engineOptions.restart;
        if (!restart) throw new Error('这个代理没有接重启');
        await restart();
      }
      child?.send({ t: 'hrep', id, ok: true, value });
    } catch (err) {
      child?.send({ t: 'hrep', id, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  /** 投递时把这一组候选交给子进程里登记的那个投影函数。 */
  private projectorFor(projector: number): CandidateProjector {
    let project = this.projectors.get(projector);
    if (!project) {
      project = async (candidates) => {
        const projections = (await this.rpc({
          kind: 'project',
          projector,
          candidates: candidates.map(({ project: _project, ...candidate }) => candidate),
        })) as IpcProjection[];
        return projections.map((projection) => ({ ...projection, event: withBlobInputs(projection.event) }));
      };
      this.projectors.set(projector, project);
    }
    return project;
  }

  private onNote(note: EngineNote<State>): void {
    const host = this.host;
    if (!host) return;
    switch (note.kind) {
      case 'log':
        emitLogNote(host.log, note, this.engineOptions.timezone ?? SYSTEM_TIMEZONE);
        return;
      case 'usage':
        host.reportUsage(note.usage, note.opts);
        return;
      case 'arm-deferred': {
        /** 事件消费时请求子进程渲染；RPC 失败返回 null。 */
        const type = note.type;
        host.pushDeferred(
          {
            type,
            ...(note.senderKey !== undefined ? { senderKey: note.senderKey } : {}),
            ...(note.meta !== undefined ? { meta: note.meta } : {}),
            ...(note.tags !== undefined ? { tags: note.tags } : {}),
            render: async () => {
              try {
                return (await this.rpc(
                  { kind: 'render-deferred', type },
                  DEFERRED_RENDER_TIMEOUT_MS,
                )) as string | null;
              } catch {
                return null;
              }
            },
          },
          note.trigger !== undefined ? { trigger: note.trigger } : undefined,
        );
        return;
      }
      case 'status':
        this.declCache = note.decl;
        this.storageCache = note.storage;
        this.state = note.state;
        return;
      case 'store-secret':
        this.engineOptions.secrets?.store(note.name, note.value);
        return;
      case 'persist':
        this.engineOptions.persist?.(note.patch);
        return;
      case 'stream-send':
        this.streams.get(note.stream)?.send(note.data);
        return;
      case 'stream-close': {
        const socket = this.streams.get(note.stream);
        this.streams.delete(note.stream);
        socket?.close(note.reason);
        return;
      }
    }
  }

  protected rpc(req: EngineRequest<Init>, timeoutMs?: number): Promise<unknown> {
    const child = this.child;
    if (!child || !child.connected) return Promise.reject(new Error(`${this.label} 引擎子进程未运行`));
    const id = this.nextReqId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs === undefined
        ? null
        : setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`子进程 ${timeoutMs / 1000}s 未回执(${req.kind})`));
          }, timeoutMs);
      timer?.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      child.send({ t: 'req', id, req });
    });
  }

  private cast(cast: EngineCast<S>): void {
    const child = this.child;
    if (!child || !child.connected) return;
    child.send({ t: 'cast', cast });
  }

  private readSecrets(): Record<string, string> | null {
    const secrets = this.engineOptions.secrets;
    return secrets ? Object.fromEntries(secrets.names.map((name) => [name, secrets.read(name)])) : null;
  }

  private readModelFacts(): ModelFactsSnapshot | null {
    const facts = this.host?.modelFacts;
    if (!facts) return null;
    return {
      model: readFact(() => facts.model()),
      contextWindow: readFact(() => facts.contextWindow() ?? null),
      accepts: Object.fromEntries((this.engineOptions.acceptsMimes ?? []).map((mime) => [mime, readFact(() => facts.accepts(mime))])),
    };
  }

  /** 配置、密钥与模型事实变了就推给子进程:每秒采样一次,转工具调用、面板调用和面板来帧之前也各推一次。 */
  protected pushConfigIfChanged(): void {
    if (!this.ready) return;
    this.pushCapsIfChanged();
    const facts = this.readModelFacts();
    const factsJson = JSON.stringify(facts);
    if (facts && factsJson !== this.lastFactsJson) {
      this.lastFactsJson = factsJson;
      this.cast({ kind: 'model-facts', facts });
    }
    const secrets = this.readSecrets();
    const secretsJson = JSON.stringify(secrets);
    if (secrets && secretsJson !== this.lastSecretsJson) {
      this.lastSecretsJson = secretsJson;
      this.cast({ kind: 'secrets', secrets });
    }
    const json = JSON.stringify(this.engineOptions.cfg);
    if (json === this.lastConfigJson) return;
    this.lastConfigJson = json;
    this.cast({ kind: 'config', cfg: JSON.parse(json) as S });
  }

  /** 每次采样调用能力 getter。 */
  private pushCapsIfChanged(): void {
    const on = this.host?.cognition !== undefined;
    if (on === this.lastCaps) return;
    this.lastCaps = on;
    this.cast({ kind: 'caps', cognition: on });
  }
}
