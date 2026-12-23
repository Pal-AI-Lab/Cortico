/** 起本体子进程的一侧:取声明,以及在 Core 同机时监管一个经 IPC 接上来的本体。 */
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Logger } from '../core/types.ts';
import { logChildStdio } from '../core/ipc-logger.ts';
import { childExecArgv } from '../extensions/runtime.ts';
import type { BodySupervisor } from './linked-world.ts';
import type { LinkDeclaration, LinkDirs } from './protocol.ts';
import type { LinkTransport } from './peer.ts';
import { childLink } from './transport-node.ts';

export const LINK_TOKEN_ENV = 'CORTICO_LINK_TOKEN';

/** 子进程的任务。`ipc`:本体经父进程的通道接上;`socket`:本体自己连到 Core 的地址,`declHash` 是起它的一方已经报过的那份声明。 */
export type ChildTask =
  | { mode: 'describe'; pkgDir: string }
  | { mode: 'ipc'; pkgDir: string; dirs: LinkDirs }
  | { mode: 'socket'; pkgDir: string; dirs: LinkDirs; url: string; declHash: string; appWorld?: true };

const CHILD_ENTRY = fileURLToPath(new URL('./child.ts', import.meta.url));
/** 加载一个包并整理出声明的期限;重依赖的包冷启动要好几秒。 */
const DESCRIBE_TIMEOUT_MS = 60_000;
/** 意外退出之后隔多久再起。 */
const RESTART_DELAY_MS = 3000;
/** 断开通道之后等它自己退出的期限;到期终止。 */
const EXIT_WAIT_MS = 5000;

export function forkBody(task: ChildTask, options: { token?: string; env?: NodeJS.ProcessEnv } = {}): ChildProcess {
  return fork(CHILD_ENTRY, [JSON.stringify(task)], {
    execArgv: childExecArgv(),
    serialization: 'advanced',
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, ...options.env, ...(options.token ? { [LINK_TOKEN_ENV]: options.token } : {}) },
  });
}

/** 在子进程里加载包,拿它的声明。包的代码不进本进程。 */
export function describePackage(pkgDir: string): Promise<LinkDeclaration> {
  return new Promise((resolve, reject) => {
    const child = forkBody({ mode: 'describe', pkgDir });
    let stderr = '';
    child.stdout?.resume();
    child.stderr?.on('data', (data: Buffer) => { stderr = (stderr + data.toString()).slice(-4000); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${DESCRIBE_TIMEOUT_MS / 1000} 秒没有给出声明`)); }, DESCRIBE_TIMEOUT_MS);
    child.once('message', (decl) => { clearTimeout(timer); resolve(decl as LinkDeclaration); });
    child.once('error', (err) => { clearTimeout(timer); reject(err); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(stderr.trim() || `加载失败(退出码 ${code})`)); });
  });
}

export function waitExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  const gone = (): boolean => child.exitCode !== null || child.signalCode !== null;
  if (gone()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(gone()), timeoutMs);
    child.once('exit', () => { clearTimeout(timer); resolve(true); });
  });
}

export interface LocalBodyOptions {
  pkgDir: string;
  label: string;
  log: () => Logger;
  /** 给这条连接握手;接到它的 `LinkedWorld` 上之后返回,被拒绝或断开时抛错。 */
  accept(transport: LinkTransport): Promise<void>;
}

/** Core 同机的本体:要用时起进程,用完收掉,意外退出后重起。 */
export class LocalBody implements BodySupervisor {
  private child: ChildProcess | null = null;
  private wanted = false;
  private dirs: LinkDirs | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  /** 正在起的那个进程;重起和 `start()` 撞上时共用它。 */
  private spawning: Promise<void> | null = null;

  constructor(private readonly options: LocalBodyOptions) {}

  start(dirs: LinkDirs): Promise<void> {
    this.dirs = dirs;
    this.wanted = true;
    this.cancelRestart();
    return this.bringUp();
  }

  private bringUp(): Promise<void> {
    return this.spawning ??= this.spawn().finally(() => { this.spawning = null; });
  }

  private cancelRestart(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
  }

  private async spawn(): Promise<void> {
    const { label } = this.options;
    const log = this.options.log();
    const child = forkBody({ mode: 'ipc', pkgDir: this.options.pkgDir, dirs: this.dirs! });
    this.child = child;
    logChildStdio(child, log);
    let ready = false;
    const exited = new Promise<never>((_resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`「${label}」的进程退出了(退出码 ${code})`)));
    });
    child.once('exit', (code) => {
      // 已经另起了一个
      if (this.child !== child) return;
      this.child = null;
      if (!this.wanted || !ready) return;
      log.error(`「${label}」的进程意外退出(退出码 ${code}),${RESTART_DELAY_MS / 1000} 秒后重起`);
      this.scheduleRestart();
    });
    await Promise.race([this.options.accept(childLink(child)), exited]);
    ready = true;
  }

  private scheduleRestart(): void {
    if (this.restartTimer || !this.wanted) return;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.wanted) return;
      void this.bringUp().catch((err: unknown) => {
        this.options.log().error(`「${this.options.label}」没有重起成功,继续重试`, { err });
        this.scheduleRestart();
      });
    }, RESTART_DELAY_MS);
    this.restartTimer.unref?.();
  }

  async stop(): Promise<void> {
    this.wanted = false;
    this.cancelRestart();
    const { child } = this;
    if (!child) return;
    if (child.connected) child.disconnect();
    if (await waitExit(child, EXIT_WAIT_MS)) return;
    child.kill('SIGKILL');
    if (!await waitExit(child, EXIT_WAIT_MS)) throw new Error(`「${this.options.label}」的进程没有退出`);
  }
}
