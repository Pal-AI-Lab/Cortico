/**
 * 不需要自己写代理的 World 用这一个:同一个按 `WorldContext` 创建 World 的工厂,在主进程造一个不启动的
 * 实例提供静态声明(工具表、`webUi()` 的面板、配置组、提示词文档、存储清单),在引擎子进程
 * (`context-child.ts`)造真正运行的那个。
 *
 * 子进程在线时,灯、徽标、链接和存储占用读它报的状态,面板调用、存储清除、环境提示词变量转给它;
 * 子进程没起(World 未启用)时都落在主进程那个实例上。
 */
import type { Language } from '../core/language.ts';
import type { ToolDef, World, WorldStreamSocket, WorldWebUiDecl } from '../core/types.ts';
import type { WorldContext, WorldSection } from '../world.ts';
import { EngineProxy } from './proxy.ts';
import type { ContextEngineInit } from './ipc.ts';

export interface ContextEngineProxyOptions<S extends WorldSection, W extends World = World> {
  ctx: WorldContext<S>;
  /** 主进程和子进程都用它造实例;主进程那个不启动,子进程每次起来时重造一次。 */
  create(ctx: WorldContext<S>): W;
  /** 子进程入口文件的路径;那个文件用同一个工厂调 `runContextEngine`。 */
  entry: string;
  /** 日志和报错里称呼这个引擎的名字。 */
  label: string;
  /** 这个 World 经 `ctx.secret` 读的密钥名。 */
  secretNames?: readonly string[];
  /** 这个 World 经 `host.modelFacts.accepts` 问的 MIME。 */
  acceptsMimes?: readonly string[];
}

/**
 * `State` 是子进程入口随状态上报的 World 自有数据(`runContextEngine` 的第二个参数),子类经 `this.state` 读;
 * `W` 是工厂造出的 World 的类型,子类经 `this.shell` 读主进程那个实例。
 */
export class ContextEngineProxy<S extends WorldSection, State = null, W extends World = World>
  extends EngineProxy<S, ContextEngineInit<S>, State> {
  readonly id: string;

  protected readonly label: string;
  protected readonly entry: string;

  protected readonly surfaceStopErrors = true;

  /** World 有这两个成员时才挂上,Core 按成员在不在决定调不调。 */
  onTurnEnded?: World['onTurnEnded'];
  shutdownVerification?: World['shutdownVerification'];

  private readonly ctx: WorldContext<S>;
  private readonly create: (ctx: WorldContext<S>) => W;
  /** 不启动的实例:只读它的声明。 */
  protected shell: W;
  /** 子进程没起时接到主进程实例上的面板推送连接。 */
  private readonly shellSockets = new Set<WorldStreamSocket>();

  constructor(options: ContextEngineProxyOptions<S, W>) {
    const { ctx } = options;
    super({
      cfg: ctx.cfg,
      timezone: ctx.timezone,
      ...(options.secretNames
        ? { secrets: { names: options.secretNames, read: (name) => ctx.secret(name), store: (name, value) => ctx.storeSecret(name, value) } }
        : {}),
      ...(options.acceptsMimes ? { acceptsMimes: options.acceptsMimes } : {}),
      persist: (patch) => ctx.persist(patch as Parameters<typeof ctx.persist>[0]),
      restart: () => ctx.restart(),
    });
    this.ctx = ctx;
    this.id = ctx.id;
    this.label = options.label;
    this.entry = options.entry;
    this.create = options.create;
    const shell = options.create(ctx);
    this.shell = shell;
    if (shell.onTurnEnded) this.onTurnEnded = (context) => this.castTurnEnded(context);
    if (shell.shutdownVerification) {
      // 停过之后读子进程停止时给的结果;还没启动过时读主进程实例。
      this.shutdownVerification = (language) => this.shutdownChecksIn(language) ?? this.shell.shutdownVerification!(language);
    }
  }

  /**
   * 子进程起来后,原先接在主进程实例上的面板推送连接关掉,对端重连时接到子进程。主进程实例跟着重建:
   * 它和子进程里那个按同一份配置和密钥创建,构造时定下的声明(工具表、存储)才和子进程对得上。
   */
  protected onReady(): void {
    for (const socket of [...this.shellSockets]) socket.close();
    this.shell = this.create(this.ctx);
  }

  protected init(cfg: S): ContextEngineInit<S> {
    const { ctx } = this;
    return {
      cfg,
      id: ctx.id,
      timezone: ctx.timezone,
      botName: ctx.botName,
      botDir: ctx.botDir,
      packageDir: ctx.packageDir,
      dataDir: ctx.dataDir,
      repoRoot: ctx.repoRoot,
    };
  }

  async envPromptVars(): Promise<Record<string, string> | null> {
    if (this.engineReady) {
      try {
        // 先投最新配置,让这次读到刚写入的值。
        this.pushConfigIfChanged();
        return (await this.rpc({ kind: 'env-prompt-vars' })) as Record<string, string> | null;
      } catch {
        /** 子进程在这次读取期间退出:用主进程实例的值。 */
      }
    }
    return this.shell.envPromptVars();
  }

  tools(): ToolDef[] {
    return this.proxiedTools(this.shell.tools(), (name, message, thrown) => {
      // 工具自己抛的错照进程内的样子抛给 Core。
      if (thrown) throw new Error(message);
      return { text: `[${name}] engine process unavailable: ${message}`, failed: true };
    });
  }

  webUi(language: Language = 'zh'): WorldWebUiDecl {
    const { invoke, storage, stream, ...declared } = this.shell.webUi?.(language) ?? {};
    const status = this.statusDecl(language);
    return {
      ...declared,
      ...(status?.lamps ? { lamps: status.lamps } : {}),
      ...(status?.badges ? { badges: status.badges } : {}),
      ...(status?.links ? { links: status.links } : {}),
      ...(invoke
        ? {
            invoke: (panel, method, args) => (this.engineReady
              ? this.panelCall(panel, method, args, language)
              : invoke(panel, method, args)),
          }
        : {}),
      ...(stream
        ? {
            stream: (panel, socket) => {
              if (this.engineReady) {
                this.bridgeStream(panel, socket, language);
                return;
              }
              this.shellSockets.add(socket);
              socket.onClose(() => this.shellSockets.delete(socket));
              stream(panel, socket);
            },
          }
        : {}),
      ...(storage
        ? {
            storage: storage.map(({ stat, clear, ...decl }) => this.storagePart(decl, language, { stat, clear })),
          }
        : {}),
    };
  }
}
