/**
 * 与监管进程的 IPC:上报 data 目录、请求重启、报告关机阶段。重启先写标志文件，再发 IPC 消息，
 * 文件作为通知中断时的 fallback。仅在 CORTICO_SUPERVISED 启用时使用 IPC；其他宿主可能将同一通道用于自己的协议。
 */
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { InstanceLockedError } from './core/instance-lock.ts';
import type { CoreConfig, LLMProviderEntry } from './core/types.ts';

export const RESTART_FLAG_FILE = '.restart-request';

/** 表示进程由支持重启的启动器监管。 */
export const SUPERVISED_ENV = 'CORTICO_SUPERVISED';

/** 与 bin/cortico.mjs 的 RESTART_MESSAGE 保持一致。 */
export const RESTART_MESSAGE = 'cortico:restart';
/** 上报 data 目录；与 bin/cortico.mjs 的 READY_MESSAGE 保持一致。 */
export const READY_MESSAGE = 'cortico:ready';
/** 起好了，`{ type, port, token }`:没开 WebUI 时 `port` 为 null;设了访问密码时 `token` 是本机调接口用的登录态，没设时为 null。 */
export const STARTED_MESSAGE = 'cortico:started';
/**
 * 起不来，而且重起也会碰上同一件事:`{ type, kind: 'locked', pid, file }` 是数据目录被另一个进程占着,
 * `{ type, kind: 'ports-busy', from, to }` 是候选的 WebUI 端口都监听不了。别的原因只有退出码和标准错误。
 */
export const START_FAILED_MESSAGE = 'cortico:start-failed';
/** 主循环异常退出时也关机、以非零码退出,由宿主重起;不设时 WebUI 留着供查看。 */
export const EXIT_ON_LOOP_EXIT_ENV = 'CORTICO_EXIT_ON_LOOP_EXIT';
/** 关机阶段，`{ type, phase }`;宿主据此决定何时开始强制结束的倒计时。 */
export const SHUTDOWN_MESSAGE = 'cortico:shutdown';

export function isSupervised(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[SUPERVISED_ENV] === '1' || env[SUPERVISED_ENV] === 'true';
}

/**
 * 启动时是否暂停事件投递。每一轮受监管的启动拿到同一份环境和同一串参数，
 * 所以这个值也是重启后的状态。
 */
export function startsPaused(env: NodeJS.ProcessEnv = process.env, argv: readonly string[] = process.argv): boolean {
  return env.CORTICO_START_PAUSED === '1' || env.CORTICO_START_PAUSED === 'true' || argv.includes('--paused');
}

function notifyLauncher(message: { type: string; dataDir?: string; port?: number | null; token?: string | null }, env = process.env): void {
  if (!isSupervised(env)) return;
  process.send?.(message);
}

export function announceDataDir(dataDir: string, env = process.env): void {
  notifyLauncher({ type: READY_MESSAGE, dataDir }, env);
}

export function announceStarted(port: number | null, token: string | null): void {
  notifyLauncher({ type: STARTED_MESSAGE, port, token });
}

/** `START_FAILED_MESSAGE` 的内容;不属于那两种时为 null。`webPort` 是配置的端口。 */
export function startFailure(err: unknown, webPort: number): { kind: 'locked'; pid: number | null; file: string } | { kind: 'ports-busy'; from: number; to: number } | null {
  if (err instanceof InstanceLockedError) return { kind: 'locked', pid: err.pid, file: err.file };
  // WebApp 试完候选端口后抛的是最后一次 listen 的错误,带着那个端口
  const { code, port } = (err ?? {}) as { code?: unknown; port?: unknown };
  return (code === 'EADDRINUSE' || code === 'EACCES') && typeof port === 'number' && port >= webPort
    ? { kind: 'ports-busy', from: webPort, to: port } : null;
}

/** 发完才返回:调用方随后就退出。 */
export function announceStartFailure(failure: NonNullable<ReturnType<typeof startFailure>>): Promise<void> {
  if (!isSupervised() || !process.connected) return Promise.resolve();
  return new Promise((done) => { process.send!({ type: START_FAILED_MESSAGE, ...failure }, () => done()); });
}

/**
 * `waiting-extensions`:关机开始，暂停事件投递并等正在进行的扩展装卸;`stopping`:停止 World、
 * Persona 等其余步骤开始。各步时限见 bot.ts 的 SHUTDOWN_BUDGET_MS。
 */
export function announceShutdown(phase: 'waiting-extensions' | 'stopping'): void {
  if (!isSupervised() || !process.connected) return;
  process.send?.({ type: SHUTDOWN_MESSAGE, phase }, () => {});
}

/** 请求重启后，由调用方执行关机。 */
export function requestRestart(dataDir: string, env = process.env): void {
  writeFileSync(join(dataDir, RESTART_FLAG_FILE), new Date().toISOString() + '\n', 'utf8');
  notifyLauncher({ type: RESTART_MESSAGE }, env);
}

export function consumeBootFlags(dataDir: string): void {
  const restartFlag = join(dataDir, RESTART_FLAG_FILE);
  if (existsSync(restartFlag)) {
    try {
      rmSync(restartFlag);
    } catch {
      // 启动器也会删除此标志；直接启动时残留文件不触发重启。
    }
  }
}

export function listensOnEveryInterface(bound: string | null): boolean {
  return bound === '0.0.0.0' || bound === '::';
}

/** 本机打得开的 WebUI 地址:监听所有网卡时给回环地址,IPv6 加方括号。 */
export function webUiUrlOf(bound: string | null, port: number): string {
  const host = bound === null || listensOnEveryInterface(bound) ? '127.0.0.1' : bound.includes(':') ? `[${bound}]` : bound;
  return `http://${host}:${port}/`;
}

/** 空选择允许进入 WebUI 完成配置；非空名称必须引用已有连接。 */
export function providerAtBoot(config: Pick<CoreConfig, 'activeProvider' | 'providers'>): LLMProviderEntry | undefined {
  if (!config.activeProvider) return undefined;
  const entry = config.providers[config.activeProvider];
  if (!entry) {
    throw new Error(`activeProvider="${config.activeProvider}" 在 providers 段里不存在(现有: ${Object.keys(config.providers).join(' / ') || '无'})`);
  }
  return entry;
}
