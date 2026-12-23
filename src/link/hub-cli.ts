/**
 * Hub 的命令行(`pnpm hub`),也是 App 起 Hub 进程的入口。有 IPC 通道时把控制接口的端口和 token 告诉父进程,通道断开就退出。
 * 同一个目录只有一个 Hub 在跑;别的命令经控制接口交给它做,没有在跑时起一个临时的来做。
 */
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { LocalizedError, resolveLanguage } from '../core/language.ts';
import { acquireInstanceLock, instanceIsRunning } from '../core/instance-lock.ts';
import { readTextFile, Runlog } from '../core/util.ts';
import { writeSecretFile } from '../config-file.ts';
import { repoRoot } from '../paths.ts';
import { WEBUI_LANGUAGE_HEADER } from '../web/shared/webui-protocol.ts';
import { Hub, type HubState } from './hub.ts';
import { serveHub } from './hub-server.ts';
import { linkText } from './strings.ts';

/** 父进程经 IPC 收到的消息类型。 */
export const HUB_READY_MESSAGE = 'cortico:hub';
/** `{ type, target }`:连到哪个 Core,`{ address, token }`,还没配对时为 null。起来时发一次,之后变了再发。 */
export const HUB_TARGET_MESSAGE = 'cortico:hub-target';

const USAGE = `用法: pnpm hub [命令] [--dir=<目录>]

  (不带命令)                   一直运行:把装在这台机器上的 World 接到配对过的 Core 上
  pair <地址> <配对码>          和一个 Core 配对;地址和配对码在它的「其他设备」页上,或在那台机器上跑 pnpm pair
  forget                       忘掉配对过的 Core
  list                         装了哪些 World、连没连着
  add <包名[@版本] 或目录>      装一个扩展:支持 Cortico Link 的 World 装在这台机器上,其余的装到 Core 那台
  remove <包名>                卸载

--dir 缺省是 Cortico 目录下的 hub/,扩展、配对信息和 World 的数据都放在里面。`;

const CONTROL_FILE = 'control.json';

interface Control { port: number; token: string }

type Call = <T>(path: string, body?: unknown) => Promise<T>;

const caller = ({ port, token }: Control): Call => async <T>(path: string, body?: unknown): Promise<T> => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', [WEBUI_LANGUAGE_HEADER]: 'zh' },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  });
  const out = await res.json() as T & { error?: string };
  if (!res.ok) throw new Error(out.error ?? `${res.status} ${res.statusText}`);
  return out;
};

const STATE_TEXT = { connecting: '正在连接', online: '已连接', offline: '没有连上', rejected: '被拒绝' } as const;

function printState({ target, worlds }: HubState): void {
  console.log(target ? `  Core     ${target.core.name}(${target.address})` : '  Core     还没有配对');
  for (const world of worlds) {
    console.log(`  World    ${world.label} · ${world.package.name}@${world.package.version} · ${STATE_TEXT[world.state]}${world.running ? ' · 正在运行' : ''}${world.detail ? ` · ${world.detail}` : ''}`);
  }
  if (!worlds.length) console.log('  还没有装 World');
}

async function command(call: Call, name: string, args: string[]): Promise<void> {
  switch (name) {
    case 'pair': {
      if (args.length !== 2) throw new Error(USAGE);
      printState(await call<HubState>('/api/hub/pair', { address: args[0], code: args[1] }));
      return;
    }
    case 'forget': printState(await call<HubState>('/api/hub/forget', {})); return;
    case 'list': printState(await call<HubState>('/api/hub')); return;
    case 'add': {
      const spec = args[0];
      if (!spec) throw new Error(USAGE);
      const at = spec.lastIndexOf('@');
      const body = existsSync(join(spec, 'package.json')) ? { path: resolve(spec) }
        : at > 0 ? { name: spec.slice(0, at), version: spec.slice(at + 1) } : { name: spec };
      console.log((await call<{ result: string }>('/api/extensions/install', body)).result);
      return;
    }
    case 'remove': {
      if (!args[0]) throw new Error(USAGE);
      console.log((await call<{ result: string }>('/api/extensions/uninstall', { name: args[0] })).result);
      return;
    }
    default: throw new Error(USAGE);
  }
}

/** 做完一条命令返回 true;一直运行的那种返回 false。 */
async function main(argv: string[]): Promise<boolean> {
  const flag = (name: string): string | undefined => argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const [name, ...args] = argv.filter((arg) => !arg.startsWith('--'));
  if (argv.includes('--help')) { console.log(USAGE); return true; }
  const dir = resolve(flag('dir') ?? join(repoRoot(), 'hub'));
  const controlFile = join(dir, CONTROL_FILE);
  if (name && instanceIsRunning(dir) && existsSync(controlFile)) {
    await command(caller(JSON.parse(readTextFile(controlFile)) as Control), name, args);
    return true;
  }

  mkdirSync(dir, { recursive: true });
  const language = resolveLanguage(flag('language'));
  const runlog = new Runlog(join(dir, 'hub.log'), { stdout: !name });
  const lock = acquireInstanceLock(dir, { log: runlog.logger('hub') });
  const { version } = JSON.parse(readTextFile(join(repoRoot(), 'package.json'))) as { version?: string };
  const hub = await Hub.open({
    dir, language, log: runlog.logger('hub'),
    app: { id: flag('app-id') ?? 'cortico-hub', name: flag('app-name') ?? 'Cortico Hub', version: flag('app-version') ?? version ?? '0' },
    ...(flag('device') ? { device: flag('device')! } : {}),
    ownWorlds: argv.filter((arg) => arg.startsWith('--own-world=')).map((arg) => arg.slice('--own-world='.length)),
    onTarget: (target) => { process.send?.({ type: HUB_TARGET_MESSAGE, target }); },
  });
  const server = await serveHub(hub);
  const control: Control = { port: server.port, token: server.token };
  const close = async (): Promise<void> => {
    rmSync(controlFile, { force: true });
    await server.close();
    await hub.close();
    lock.release();
  };
  if (name) {
    try { await command(caller(control), name, args); } finally { await close(); }
    return true;
  }

  writeSecretFile(controlFile, JSON.stringify(control));
  process.send?.({ type: HUB_READY_MESSAGE, ...control });
  if (!process.send) {
    printState(hub.state());
    if (!hub.state().target) console.log(`\n  ${linkText(language).notPaired}。pnpm hub pair <地址> <配对码>\n`);
  }
  let leaving = false;
  const leave = (): void => {
    if (leaving) return;
    leaving = true;
    void close().finally(() => process.exit(0));
  };
  process.on('disconnect', leave);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, leave);
  return false;
}

main(process.argv.slice(2)).then((done) => { if (done) process.exit(0); }, (err: unknown) => {
  console.error(err instanceof LocalizedError ? err.describe(resolveLanguage(undefined)) : err instanceof Error ? err.message : String(err));
  process.exit(1);
});
