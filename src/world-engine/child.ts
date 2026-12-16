/**
 * 引擎子进程一侧:`runEngine` 接上与主进程代理(`proxy.ts`)的 IPC,按 init 请求创建并启动 World,
 * 之后执行转来的工具、面板、存储清除和延迟渲染请求,把 World 对宿主的调用转回主进程,每秒上报状态。
 * World 的入口文件只需调用它。
 */
import { createIpcLogger } from '../core/ipc-logger.ts';
import { withAnchors } from '../core/log-context.ts';
import type { Language } from '../core/language.ts';
import type {
  AsyncEventStoreReader, CandidateProjector, DeferredRendered, EventEnvelope, EventStoreReader, Logger, StoragePart,
  ToolOutcome, World, WorldHost, WorldStreamSocket,
} from '../core/types.ts';
import {
  blobsToIpc, withIpcBlobs,
  type ChildToMain, type CognitionReply, type EngineInit, type EngineRequest, type EngineStatusDecl, type FactRead,
  type HostRequest, type IpcProjection, type IpcToolOutcome, type IpcToolReply, type MainToChild,
  type ModelFactsSnapshot, type ShutdownChecks, type StorageStat,
} from './ipc.ts';

/** 认知请求的 RPC 超时为 16 分钟。 */
const COGNITION_RPC_TIMEOUT_MS = 16 * 60_000;
const STATUS_INTERVAL_MS = 1000;

/** World 在子进程里够得到的、要经主进程办的几件事。 */
export interface EngineServices {
  /** 代理声明过的密钥的现值;没声明的名字抛错。 */
  secret(name: string): string;
  storeSecret(name: string, value: string): void;
  /** 写回配置段:先改子进程这份,再交主进程落盘。 */
  persist(patch: Record<string, unknown>): void;
  restart(): Promise<void>;
}

export interface EngineOptions<S, Init extends EngineInit<S>, W extends World, State> {
  /** 按 init 创建 World;`init.cfg` 是此后随配置推送原地更新的那个对象。 */
  create(init: Init, services: EngineServices): W;
  /** 随状态一起上报给代理的 World 自有数据。 */
  state(world: W): State;
  /** 上报灯、徽标、链接时算哪几种界面语言。 */
  statusLanguages: readonly Language[];
  /** 未捕获异常后等 `stop()` 的期限,到期强制退出;缺省一直等。 */
  fatalStopMs?: number;
  /** 推事件、推候选、取走待投事件等主进程回执的期限;缺省一直等。 */
  hostCallMs?: number;
}

/** 同步 Core 接口不能经异步 IPC 调用，使用时抛错。 */
const unavailable = (what: string): never => {
  throw new Error(`${what} 在子进程宿主里不可用`);
};

const store: EventStoreReader = {
  get: () => unavailable('store.get'),
  latestCursor: () => unavailable('store.latestCursor'),
  range: () => unavailable('store.range'),
  around: () => unavailable('store.around'),
  grep: () => unavailable('store.grep'),
};

/** IPC 走 JSON:回执里的图片字节转成 base64,主进程代理还原。 */
function toolOutcomeOverIpc(out: string | ToolOutcome): string | IpcToolOutcome {
  if (typeof out === 'string') return out;
  if (!out.blobs) return { text: out.text, ...(out.failed ? { failed: out.failed } : {}) };
  return { ...out, blobs: blobsToIpc(out.blobs) };
}

function factValue<T>(read: FactRead<T>): T {
  if ('error' in read) throw new Error(read.error);
  return read.value;
}

function applyCfg(target: Record<string, unknown>, next: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(next)) {
    const cur = target[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object' && !Array.isArray(cur)) {
      applyCfg(cur as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      target[k] = v;
    }
  }
}

function storageStats(parts: StoragePart[]): StorageStat[] {
  return parts.map((p) => {
    let stat = '';
    try {
      stat = p.stat();
    } catch {
      stat = '(取不到)';
    }
    return {
      key: p.key,
      label: p.label,
      kind: p.kind,
      location: p.location,
      danger: p.danger,
      note: p.note,
      order: p.order,
      stat,
    };
  });
}

export function runEngine<S, Init extends EngineInit<S>, W extends World, State>(
  options: EngineOptions<S, Init, W, State>,
): void {
  function send(msg: ChildToMain<State>): void {
    process.send?.(msg);
  }

  const log: Logger = createIpcLogger((note) => send({ t: 'note', note }), '');

  let nextHostReqId = 1;
  const pendingHost = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> | null }>();

  /** `timeoutMs` 为 null 时不设期限。 */
  function hostRpc(req: HostRequest, timeoutMs: number | null = options.hostCallMs ?? null): Promise<unknown> {
    const id = nextHostReqId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs === null
        ? null
        : setTimeout(() => {
            pendingHost.delete(id);
            reject(new Error(`主进程 ${timeoutMs / 1000}s 未回执宿主调用(${req.kind})`));
          }, timeoutMs);
      timer?.unref?.();
      pendingHost.set(id, { resolve, reject, timer });
      send({ t: 'hreq', id, req });
    });
  }

  /** 按事件类型保存延迟渲染回调。 */
  const textRender = (render: () => DeferredRendered | null | Promise<DeferredRendered | null>) =>
    async (): Promise<string | null> => {
      const out = await render();
      return out === null || typeof out === 'string' ? out : out.text;
    };
  const deferredRenders = new Map<string, () => Promise<string | null>>();

  let cognitionOn = false;

  /** 跨进程请求失败返回含 error 的结果。 */
  const cognitionHost: NonNullable<WorldHost['cognition']> = {
    request: async (req) => {
      try {
        return (await hostRpc({ kind: 'cognition', req }, COGNITION_RPC_TIMEOUT_MS)) as CognitionReply;
      } catch (e) {
        return { error: `后台思考没跑成:${e instanceof Error ? e.message : String(e)}` };
      }
    },
  };

  /** 投影函数留在子进程;主进程按登记号来调。 */
  const projectorIds = new Map<CandidateProjector, number>();
  const projectors = new Map<number, CandidateProjector>();
  function projectorId(project: CandidateProjector): number {
    let id = projectorIds.get(project);
    if (id === undefined) {
      id = projectorIds.size + 1;
      projectorIds.set(project, id);
      projectors.set(id, project);
    }
    return id;
  }

  /** 读事件库和附件不设期限:一次查询可以读回整段历史,进程内时也没有期限。 */
  const storeCall = (method: keyof EventStoreReader) => (...args: unknown[]) => hostRpc({ kind: 'store', method, args }, null);
  const storeAsync = {
    get: async (cursor: number) => (await storeCall('get')(cursor)) ?? undefined,
    latestCursor: storeCall('latestCursor'),
    range: storeCall('range'),
    around: storeCall('around'),
    grep: storeCall('grep'),
  } as AsyncEventStoreReader;

  let facts: ModelFactsSnapshot | null = null;
  const currentFacts = (): ModelFactsSnapshot => facts ?? unavailable('modelFacts');

  const host: WorldHost = {
    pushEvent: (e, opts) => hostRpc({ kind: 'push', evt: withIpcBlobs(e), opts }) as Promise<EventEnvelope>,
    pushCandidate: (spec, opts) => hostRpc({
      kind: 'push-candidate',
      projector: projectorId(spec.project),
      sourceEvents: spec.sourceEvents.map((event) => withIpcBlobs(event)),
      gateText: spec.gateText,
      value: spec.value,
      ...(spec.origin ? { origin: spec.origin } : {}),
      ...(opts?.trigger ? { trigger: opts.trigger } : {}),
    }) as Promise<readonly EventEnvelope[]>,
    pushDeferred: (e, opts) => {
      deferredRenders.set(e.type, textRender(e.render));
      send({
        t: 'note',
        note: {
          kind: 'arm-deferred',
          type: e.type,
          ...(e.senderKey !== undefined ? { senderKey: e.senderKey } : {}),
          ...(e.meta !== undefined ? { meta: e.meta } : {}),
          ...(e.tags !== undefined ? { tags: e.tags } : {}),
          ...(opts?.trigger !== undefined ? { trigger: opts.trigger } : {}),
        },
      });
    },
    store,
    storeAsync,
    drainPendingEvents: () => hostRpc({ kind: 'drain' }) as Promise<EventEnvelope[]>,
    /** 读主进程最近推来的快照;没声明给子进程的 MIME 问了抛错。 */
    modelFacts: {
      model: () => factValue(currentFacts().model),
      accepts: (mime) => {
        const read = currentFacts().accepts[mime];
        if (!read) throw new Error(`MIME ${mime} 没有声明给引擎子进程`);
        return factValue(read);
      },
      contextWindow: () => factValue(currentFacts().contextWindow) ?? undefined,
    },
    blob: () => unavailable('blob'),
    blobAsync: async (handle) => {
      const blob = (await hostRpc({ kind: 'blob', handle }, null)) as { b64: string; mime: string } | null;
      return blob ? { bytes: Buffer.from(blob.b64, 'base64'), mime: blob.mime } : null;
    },
    reportUsage: (usage, opts) => send({ t: 'note', note: { kind: 'usage', usage, opts } }),
    /** 能力随配置消息更新。 */
    get cognition(): WorldHost['cognition'] {
      return cognitionOn ? cognitionHost : undefined;
    },
    log,
  };

  let mod: W | null = null;
  let cfg: S | null = null;
  let secrets: Record<string, string> = {};

  const services: EngineServices = {
    secret: (name) => {
      const value = secrets[name];
      if (value === undefined) throw new Error(`密钥 ${name} 没有声明给引擎子进程`);
      return value;
    },
    storeSecret: (name, value) => {
      secrets[name] = value;
      send({ t: 'note', note: { kind: 'store-secret', name, value } });
    },
    persist: (patch) => {
      if (cfg) applyCfg(cfg as unknown as Record<string, unknown>, patch);
      send({ t: 'note', note: { kind: 'persist', patch } });
    },
    restart: async () => {
      await hostRpc({ kind: 'restart' }, null);
    },
  };
  /** 面板推送通道在子进程这头的连接对象,按主进程给的号对上。 */
  const streams = new Map<number, { deliver(text: string): void; closed(): void }>();
  function openStream(stream: number, panel: string, language: Language): void {
    const onMessage: Array<(text: string) => void> = [];
    const onClose: Array<() => void> = [];
    let open = true;
    const socket: WorldStreamSocket = {
      send: (data) => {
        if (open) send({ t: 'note', note: { kind: 'stream-send', stream, data } });
      },
      close: (reason) => {
        if (!open) return;
        send({ t: 'note', note: { kind: 'stream-close', stream, ...(reason !== undefined ? { reason } : {}) } });
        end();
      },
      onMessage: (cb) => { onMessage.push(cb); },
      onClose: (cb) => { onClose.push(cb); },
      get open() {
        return open;
      },
    };
    function end(): void {
      if (!open) return;
      open = false;
      streams.delete(stream);
      for (const cb of onClose) cb();
    }
    streams.set(stream, { deliver: (text) => { for (const cb of onMessage) cb(text); }, closed: end });
    // World 不认这个面板时抛错;进程内时服务端据此关掉连接,这里把原因带回去关。
    try {
      const attach = mod?.webUi?.(language).stream;
      if (!attach) throw new Error('World 没有面板推送通道');
      attach(panel, socket);
    } catch (err) {
      socket.close(err instanceof Error ? err.message : String(err));
    }
  }

  function shutdownChecks(world: W): ShutdownChecks | null {
    if (!world.shutdownVerification) return null;
    const checks: ShutdownChecks = {};
    for (const language of options.statusLanguages) checks[language] = world.shutdownVerification(language);
    return checks;
  }

  let statusTimer: ReturnType<typeof setInterval> | null = null;
  let lastStatus = '';

  function pushStatus(): void {
    if (!mod) return;
    const world = mod;
    const decl: Partial<Record<Language, EngineStatusDecl>> = {};
    const storage: Partial<Record<Language, StorageStat[]>> = {};
    for (const language of options.statusLanguages) {
      const ui = world.webUi?.(language) ?? {};
      decl[language] = { lamps: ui.lamps, badges: ui.badges, links: ui.links };
      storage[language] = storageStats(ui.storage ?? []);
    }
    const note = {
      kind: 'status' as const,
      decl,
      storage,
      state: options.state(world),
    };
    const key = JSON.stringify(note);
    if (key === lastStatus) return;
    lastStatus = key;
    send({ t: 'note', note });
  }

  async function handleRequest(req: EngineRequest<Init>): Promise<unknown> {
    if (req.kind === 'init') {
      if (mod) throw new Error('已经 init 过了');
      cfg = req.init.cfg;
      secrets = { ...req.init.secrets };
      facts = req.init.facts ?? null;
      mod = options.create(req.init, services);
      await mod.start(host);
      statusTimer = setInterval(pushStatus, STATUS_INTERVAL_MS);
      statusTimer.unref?.();
      return null;
    }
    if (req.kind === 'shutdown') {
      if (statusTimer) clearInterval(statusTimer);
      statusTimer = null;
      const world = mod;
      mod = null;
      // stop() 抛错时回执带着它的消息,进程照样退出。
      try {
        await world?.stop();
        return world ? shutdownChecks(world) : null;
      } finally {
        setImmediate(() => process.exit(0));
      }
    }
    if (req.kind === 'render-deferred') {
      /** 渲染失败返回 null。 */
      const render = deferredRenders.get(req.type);
      return render ? await render() : null;
    }
    if (!mod) throw new Error('引擎还没 init');
    if (req.kind === 'env-prompt-vars') return mod.envPromptVars();
    if (req.kind === 'project') {
      const project = projectors.get(req.projector);
      if (!project) throw new Error(`未登记的投影函数 ${req.projector}`);
      const projections = await project(req.candidates.map((candidate) => ({ ...candidate, project })));
      return projections.map((projection): IpcProjection => ({ ...projection, event: withIpcBlobs(projection.event) }));
    }
    if (req.kind === 'tool') {
      const tool = mod.tools().find((t) => t.name === req.name);
      if (!tool) throw new Error(`未知工具「${req.name}」`);
      const queued: EventEnvelope[] = [];
      const out = await withAnchors({ sess: req.role, ...(req.callId ? { call: req.callId } : {}), ...(req.round !== null ? { round: req.round } : {}) }, () => tool.handler(req.args, {
        role: req.role,
        log,
        queueExternalEvents: (events) => { queued.push(...events); },
        ...(req.callId ? { callId: req.callId } : {}),
        ...(req.round !== null ? { round: req.round } : {}),
      }));
      return { out: toolOutcomeOverIpc(out), ...(queued.length ? { queued } : {}) } satisfies IpcToolReply;
    }
    if (req.kind === 'storage-clear') {
      const part = (mod.webUi?.(req.language).storage ?? []).find((p) => p.key === req.key);
      if (!part) throw new Error(`未知存储部分: ${req.key}`);
      return part.clear();
    }
    const invoke = mod.webUi?.(req.language).invoke;
    if (!invoke) throw new Error('World 没有面板调用面');
    return invoke(req.panel, req.method, req.args);
  }

  process.on('message', (msg: MainToChild<S, Init>) => {
    if (msg.t === 'req') {
      void Promise.resolve()
        .then(() => handleRequest(msg.req))
        .then(
          (value) => send({ t: 'rep', id: msg.id, ok: true, value }),
          (err: unknown) =>
            send({ t: 'rep', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
        );
      return;
    }
    if (msg.t === 'hrep') {
      const p = pendingHost.get(msg.id);
      if (!p) return;
      pendingHost.delete(msg.id);
      if (p.timer) clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.value);
      else p.reject(new Error(msg.error ?? '宿主调用失败'));
      return;
    }
    const cast = msg.cast;
    if (cast.kind === 'caps') {
      cognitionOn = cast.cognition;
      return;
    }
    if (cast.kind === 'secrets') {
      secrets = { ...cast.secrets };
      return;
    }
    if (cast.kind === 'model-facts') {
      facts = cast.facts;
      return;
    }
    if (cast.kind === 'turn-ended') {
      mod?.onTurnEnded?.(cast.context);
      return;
    }
    if (cast.kind === 'stream-open') {
      openStream(cast.stream, cast.panel, cast.language);
      return;
    }
    if (cast.kind === 'stream-message') {
      streams.get(cast.stream)?.deliver(cast.text);
      return;
    }
    if (cast.kind === 'stream-closed') {
      streams.get(cast.stream)?.closed();
      return;
    }
    if (cast.kind === 'config' && cfg) {
      applyCfg(cfg as unknown as Record<string, unknown>, cast.cfg as unknown as Record<string, unknown>);
    }
  });

  /** 父进程关闭时停止 World 及其管理的进程。 */
  process.on('disconnect', () => {
    const m = mod;
    if (!m) {
      process.exit(0);
    }
    void m.stop().finally(() => process.exit(0));
  });

  /** 未处理的 Promise 拒绝只记录日志。 */
  process.on('unhandledRejection', (reason) => {
    log.emit('error', '引擎子进程未处理的 Promise 拒绝(已忽略)', { event: 'unhandled-rejection', err: reason });
  });

  /** 致命异常先尝试停止 World,再退出。 */
  let dying = false;
  process.on('uncaughtException', (err) => {
    log.emit('error', '引擎子进程未捕获异常', { event: 'uncaught-exception', err });
    if (dying) return;
    dying = true;
    const m = mod;
    mod = null;
    if (!m) { process.exit(1); return; }
    log.emit('warn', '引擎子进程收尾中', { event: 'fatal-drain' });
    const hard = options.fatalStopMs === undefined ? null : setTimeout(() => process.exit(1), options.fatalStopMs);
    hard?.unref?.();
    void m.stop().catch(() => undefined).finally(() => { if (hard) clearTimeout(hard); process.exit(1); });
  });
}
