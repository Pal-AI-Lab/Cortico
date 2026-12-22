/**
 * 本体子进程的入口:加载一个声明支持 Cortico Link 的 World 包并跑它的本体。由 `process.ts` 起,Core 与 Hub 都用它。
 * 命令行给一个 `ChildTask` 的 JSON;token 走环境变量,不出现在进程列表里。
 */
import { pathToFileURL } from 'node:url';
import { isWorldDefinition, extensionShapeMismatch } from '../extensions.ts';
import { readTextFile } from '../core/util.ts';
import { nativePathPicker } from '../web/path-picker.ts';
import type { PathPickerOptions } from '../web/shared/path-picker.ts';
import type { WorldDefinition, WorldSection } from '../world.ts';
import { runLinkBody, type LinkBody } from './body.ts';
import { declarationOf } from './declare.ts';
import { readLinkPackage } from './package.ts';
import type { ChildTask } from './process.ts';
import { LINK_TOKEN_ENV } from './process.ts';
import { LINK_PATH, type LinkDirs, type LinkLog } from './protocol.ts';
import { parentLink } from './transport-node.ts';
import { webSocketLink } from './transport-ws.ts';

/** 致命异常之后等 World 停下的期限;到期强制退出。 */
const FATAL_STOP_MS = 15_000;

async function load(pkgDir: string): Promise<{ definition: WorldDefinition<WorldSection>; files: ReturnType<typeof readLinkPackage> }> {
  const files = readLinkPackage(pkgDir);
  const definition = ((await import(pathToFileURL(files.entry).href)) as { default?: unknown }).default;
  if (!isWorldDefinition(definition)) throw new Error(extensionShapeMismatch('world'));
  return { definition, files };
}

/** 断着的时候日志写到标准错误,由起它的进程收走。 */
function printLog({ level, area, msg, err }: LinkLog): void {
  if (level === 'trace' || level === 'debug') return;
  process.stderr.write(`[${level}] ${area ? `${area}: ` : ''}${msg}${err ? ` ${err.message}` : ''}\n`);
}

async function describe(pkgDir: string): Promise<void> {
  const { definition, files } = await load(pkgDir);
  const none: LinkDirs = { botDir: '', packageDir: '', dataDir: '', repoRoot: '' };
  const world = definition.create({
    id: definition.id, cfg: definition.defaults(), timezone: 'UTC', botName: '', ...none,
    secret: () => '', storeSecret: () => undefined, persist: () => undefined, restart: async () => undefined,
  });
  const decl = declarationOf(definition, world, { package: files.package, readFile: readTextFile, secrets: files.secrets, assets: files.assets });
  await new Promise<void>((done) => { process.send!(decl, undefined, undefined, () => done()); });
  process.exit(0);
}

async function run(task: Extract<ChildTask, { mode: 'ipc' | 'socket' }>): Promise<void> {
  const { definition, files } = await load(task.pkgDir);
  let body: LinkBody | null = null;
  let leaving = false;
  const leave = (code: number, limitMs: number): void => {
    if (leaving) return;
    leaving = true;
    setTimeout(() => process.exit(code), limitMs).unref();
    void (body?.stop() ?? Promise.resolve()).catch(() => undefined).finally(() => setImmediate(() => process.exit(code)));
  };
  const token = process.env[LINK_TOKEN_ENV];
  delete process.env[LINK_TOKEN_ENV];
  let url = task.mode === 'socket' ? task.url : '';
  if (task.mode === 'socket') {
    process.on('message', (message: { url?: string }) => {
      if (!message.url) return;
      url = message.url;
      body?.retry();
    });
  }
  body = runLinkBody({
    definition, package: files.package, secrets: files.secrets, assets: files.assets, readFile: readTextFile,
    connect: task.mode === 'ipc' ? () => parentLink() : webSocketLink({ url: () => url }),
    reconnect: task.mode === 'socket',
    ...(token ? { token } : {}),
    ...(task.mode === 'socket' ? { coreUrl: () => url.replace(/^ws/, 'http').slice(0, -LINK_PATH.length), declHash: task.declHash, ...(task.appWorld ? { appWorld: true } : {}) } : {}),
    dirs: task.dirs,
    pickPath: (options, language) => nativePathPicker.pick(options as PathPickerOptions, language),
    onOfflineLog: printLog,
    onState: (state, detail) => {
      if (task.mode === 'socket') { if (process.connected) process.send!({ state, ...detail }); return; }
      // 通道断了就是父进程没了,或者它请本体退出
      if (state === 'offline' || state === 'rejected') leave(state === 'rejected' ? 1 : 0, FATAL_STOP_MS);
    },
    onIdle: () => { if (task.mode === 'socket') leave(0, FATAL_STOP_MS); },
  });
  if (task.mode === 'socket') process.on('disconnect', () => leave(0, FATAL_STOP_MS));
  // 控制台的 Ctrl+C 同时发给父子两边;停不停由父进程说
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])]) process.on(signal, () => undefined);
  process.on('unhandledRejection', (reason) => printLog({ level: 'error', area: '', msg: '未处理的 Promise 拒绝(已忽略)', atMs: Date.now(), err: toError(reason) }));
  process.on('uncaughtException', (err) => {
    printLog({ level: 'error', area: '', msg: '未捕获异常,正在停止', atMs: Date.now(), err: toError(err) });
    leave(1, FATAL_STOP_MS);
  });
}

function toError(value: unknown): { name: string; message: string; stack?: string } {
  return value instanceof Error ? { name: value.name, message: value.stack ?? value.message } : { name: 'Error', message: String(value) };
}

const task = JSON.parse(process.argv[2]!) as ChildTask;
await (task.mode === 'describe' ? describe(task.pkgDir) : run(task)).catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
