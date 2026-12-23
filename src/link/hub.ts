/**
 * Hub:在一台没有 Core 的机器上装扩展包,把支持 Cortico Link 的 World 接到别处的 Core 上。
 *
 * 每个装好的 World 有一条占位的连接(`LinkHello.asleep`),Core 要用它时才起本体的子进程;子进程自己连到 Core,
 * 退出后占位的连接再接上。扩展目录、配对信息和 World 的数据都在 `dir` 下。
 */
import { type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '../core/types.ts';
import { LocalizedError, type Language } from '../core/language.ts';
import { logChildStdio } from '../core/ipc-logger.ts';
import { readTextFile } from '../core/util.ts';
import { writeSecretFile } from '../config-file.ts';
import { ExtensionManager, loadExtensions, type ExtensionManagerOptions, type LinkedPackage } from '../extensions.ts';
import { repoRoot } from '../paths.ts';
import { nativePathPicker, parsePathPickerOptions } from '../web/path-picker.ts';
import { findCores, type FoundCore } from './discovery.ts';
import { readLinkPackage } from './package.ts';
import { hashOf, proofOf } from './pairing.ts';
import { LinkPeer, type LinkTransport } from './peer.ts';
import { forkBody, waitExit } from './process.ts';
import {
  contentHash, HELLO_TIMEOUT_MS, LINK_PATH, LINK_VERSION,
  type CoreRequests, type LinkDirs, type LinkRejectCode,
} from './protocol.ts';
import { linkText } from './strings.ts';
import { webSocketLink } from './transport-ws.ts';

const RETRY_FIRST_MS = 500;
const RETRY_MAX_MS = 30_000;
/** 被 Core 以版本不同、World 被占用为由拒绝之后,隔这么久再问一次:那边可能升级了或让出来了。 */
const REJECTED_RETRY_MS = 60_000;
/** 本体的进程意外退出之后隔多久再接上。 */
const CRASH_DELAY_MS = 3000;
/** 断开通道之后等本体自己停好退出的期限;到期终止。 */
const EXIT_WAIT_MS = 20_000;
/** 连不上这么久之后去局域网里找一遍,之后每隔这么久再找。 */
const RELOCATE_AFTER_MS = 20_000;
const RELOCATE_EVERY_MS = 60_000;
const RELOCATE_LISTEN_MS = 3000;
const PAIR_TIMEOUT_MS = 15_000;

/** 连到哪个 Core;存在 `<dir>/hub.json`。 */
interface HubTarget {
  /** `http://主机:端口`,不带末尾的斜杠。 */
  address: string;
  token: string;
  /** 这个 Hub 在那边的 id。 */
  hub: string;
  core: { id: string; name: string };
}

export type HubLinkState = 'connecting' | 'online' | 'offline' | 'rejected';

export interface HubWorldInfo {
  id: string;
  label: string;
  package: { name: string; version: string };
  state: HubLinkState;
  /** 本体的进程在跑。 */
  running: boolean;
  /** 没连上或被拒绝的原因。 */
  detail?: string;
}

export interface HubState {
  target: { address: string; core: { id: string; name: string } } | null;
  worlds: HubWorldInfo[];
}

export interface HubOptions {
  dir: string;
  app: { id: string; name: string; version: string };
  /** 设备在 Core 那边显示的名字;缺省是机器名。 */
  device?: string;
  language: Language;
  log: Logger;
  /** App 自己用同一个 token 挂上去的 World,不由这里起;和 Core 对装了哪些时不当成多余的。 */
  ownWorlds?: readonly string[];
  /** 配对、换地址、忘掉时调用;App 的窗口和它自己的 World 照它连。 */
  onTarget?(target: { address: string; token: string } | null): void;
  run?: ExtensionManagerOptions['run'];
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** 使用者填的地址:可以不写协议,缺省 http;去掉末尾的斜杠。 */
export function coreAddress(input: string): string {
  const text = input.trim();
  const url = URL.parse(/^https?:\/\//i.test(text) ? text : `http://${text}`);
  if (!url?.hostname) throw new LocalizedError((language) => linkText(language).badAddress(input));
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export class Hub {
  readonly extensions: ExtensionManager;
  private target: HubTarget | null;
  private readonly worlds = new Map<string, HubWorld>();
  private offlineSince: number | null = null;
  private relocateTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  private constructor(readonly options: HubOptions, private readonly set: Awaited<ReturnType<typeof loadExtensions>>) {
    const file = this.targetFile;
    this.target = existsSync(file) ? JSON.parse(readTextFile(file)) as HubTarget : null;
    this.extensions = new ExtensionManager(repoRoot(), set, {
      linkedOnly: true,
      ...(options.run ? { run: options.run } : {}),
      takenWorldIds: () => this.worlds.keys(),
      addWorld: async ({ id }) => { this.track(id); },
      replaceWorld: async ({ id }) => {
        await this.drop(id);
        this.track(id);
      },
      removeWorld: async (id, remove) => {
        await this.drop(id);
        let receipt: string;
        try { receipt = await remove(); } catch (err) { this.track(id); throw err; }
        await this.reconcile([id]);
        return receipt;
      },
    });
    for (const id of set.linked.keys()) this.track(id);
    this.tellTarget();
  }

  private tellTarget(): void {
    const { target } = this;
    this.options.onTarget?.(target && { address: target.address, token: target.token });
  }

  static async open(options: HubOptions): Promise<Hub> {
    mkdirSync(join(options.dir, 'data'), { recursive: true });
    return new Hub(options, await loadExtensions(repoRoot(), { dir: join(options.dir, 'extensions'), linkedOnly: true, log: options.log }));
  }

  private get targetFile(): string { return join(this.options.dir, 'hub.json'); }
  get log(): Logger { return this.options.log; }

  // ── 连到哪个 Core ─────────────────────────────────────────────────

  /** 用配对码换 token 并记下;原来连着别的 Core 时改连这一个。 */
  async pair(address: string, code: string, language: Language = this.options.language): Promise<HubState> {
    const base = coreAddress(address);
    const { app, device } = this.options;
    let res: Response;
    try {
      res = await fetch(`${base}/api/link/pair`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-cortico-language': language },
        body: JSON.stringify({ code: code.trim(), app, device: device ?? hostname() }), signal: AbortSignal.timeout(PAIR_TIMEOUT_MS),
      });
    } catch (err) {
      throw new LocalizedError((lang) => linkText(lang).unreachable(base, errorText(err)), 502);
    }
    const body = await res.json().catch(() => ({})) as { token?: string; hub?: string; core?: { id: string; name: string } };
    if (res.status === 403) throw new LocalizedError((lang) => linkText(lang).codeRejected, 403);
    if (res.status === 429) throw new LocalizedError((lang) => linkText(lang).codeWait, 429);
    if (!res.ok || !body.token || !body.hub || !body.core) throw new LocalizedError((lang) => linkText(lang).notACore(base), 502);
    if (base.startsWith('http://')) this.log.warn('和 Core 之间是明文连接,token 和 World 的密钥在网络上看得到;要加密就在 Core 前面架 HTTPS 反向代理,或用 Tailscale 这类组网', { address: base });
    this.retarget({ address: base, token: body.token, hub: body.hub, core: body.core });
    await this.reconcile();
    return this.state();
  }

  /** 忘掉现在的 Core。那边的设备记录由那边移除。 */
  forget(): HubState {
    this.target = null;
    rmSync(this.targetFile, { force: true });
    this.tellTarget();
    for (const world of this.worlds.values()) void world.restart();
    return this.state();
  }

  private retarget(target: HubTarget): void {
    writeSecretFile(this.targetFile, `${JSON.stringify(target, null, 2)}\n`);
    this.target = target;
    this.tellTarget();
    for (const world of this.worlds.values()) void world.restart();
  }

  get token(): string | null { return this.target?.token ?? null; }
  get url(): string | null { return this.target ? `${this.target.address.replace(/^http/, 'ws')}${LINK_PATH}` : null; }

  state(): HubState {
    const { target } = this;
    return {
      target: target ? { address: target.address, core: target.core } : null,
      worlds: [...this.worlds.values()].map((world) => world.info()),
    };
  }

  /** 带着这台设备的 token 问 Core;还没配对或连不上时抛错。 */
  async fetchCore(path: string, init: RequestInit = {}): Promise<Response> {
    if (!this.target) throw new LocalizedError((language) => linkText(language).notPaired, 409);
    const { address, token } = this.target;
    try {
      return await fetch(`${address}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } });
    } catch (err) {
      throw new LocalizedError((language) => linkText(language).unreachable(address, errorText(err)), 502);
    }
  }

  private callCore(path: string, init: RequestInit = {}): Promise<Response> {
    return this.fetchCore(path, { ...init, signal: AbortSignal.timeout(PAIR_TIMEOUT_MS) });
  }

  /** 这台机器上已经没有的包,请 Core 不再列着它的 World。连不上时等下次。 */
  private async reconcile(removed: readonly string[] = []): Promise<void> {
    if (!this.target) return;
    try {
      const { hubs } = await (await this.callCore('/api/link')).json() as { hubs: Array<{ id: string; worlds: string[] }> };
      const listed = hubs.find((hub) => hub.id === this.target?.hub)?.worlds ?? [];
      const known = new Set([...this.set.records.map((record) => record.worldId), ...this.options.ownWorlds ?? []]);
      for (const id of listed) {
        if (known.has(id) && !removed.includes(id)) continue;
        await this.callCore(`/api/link/worlds/${encodeURIComponent(id)}/remove`, { method: 'POST' });
      }
    } catch (err) {
      this.log.info('没有和 Core 对上装了哪些 World,下次连上再对', { err });
    }
  }

  // ── World ─────────────────────────────────────────────────────────

  private track(id: string): void {
    const pkg = this.set.linked.get(id);
    if (!pkg || this.closed) return;
    this.worlds.set(id, new HubWorld(this, pkg));
  }

  private async drop(id: string): Promise<void> {
    const world = this.worlds.get(id);
    this.worlds.delete(id);
    await world?.stop();
  }

  /** 给 World 的目录:本机的,和 Core 那边的无关。 */
  get dirs(): LinkDirs {
    const { dir } = this.options;
    return { botDir: dir, packageDir: dir, dataDir: join(dir, 'data'), repoRoot: repoRoot() };
  }

  // ── Core 换了地址 ─────────────────────────────────────────────────

  /** 每个 World 的连接状态变了都来一下;全都连不上一阵之后去局域网里找这个 Core。 */
  noteState(): void {
    const states = [...this.worlds.values()].map((world) => world.info().state);
    if (states.includes('online') || !this.target) {
      if (this.offlineSince !== null && this.target) void this.reconcile();
      this.offlineSince = null;
      if (this.relocateTimer) clearTimeout(this.relocateTimer);
      this.relocateTimer = null;
      return;
    }
    this.offlineSince ??= Date.now();
    if (!this.relocateTimer && !this.closed) this.scheduleRelocate(RELOCATE_AFTER_MS);
  }

  private scheduleRelocate(delayMs: number): void {
    this.relocateTimer = setTimeout(() => {
      void findCores(RELOCATE_LISTEN_MS).then((found) => this.relocate(found)).finally(() => { if (this.relocateTimer && !this.closed) this.scheduleRelocate(RELOCATE_EVERY_MS); });
    }, delayMs);
    this.relocateTimer.unref?.();
  }

  /** 只有直接填 IP 的明文地址会随路由器重新分配而变;域名和反向代理的地址照旧用。 */
  async relocate(cores: readonly FoundCore[]): Promise<void> {
    const { target } = this;
    if (!target || !/^http:\/\/\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(target.address)) return;
    for (const candidate of cores.filter((core) => core.id === target.core.id).flatMap((core) => core.addresses)) {
      const address = `http://${candidate}`;
      if (address === target.address) continue;
      if (!await this.provesItself(address, target)) { this.log.warn('局域网里有台机器报了同一个 Core id,却证明不了自己配对过,没有理它', { address }); continue; }
      if (this.target !== target) return;
      this.log.info('Core 换了地址', { from: target.address, to: address });
      this.target = { ...target, address };
      writeSecretFile(this.targetFile, `${JSON.stringify(this.target, null, 2)}\n`);
      this.tellTarget();
      for (const world of this.worlds.values()) world.moved();
      return;
    }
  }

  /** 只有存着这台设备 token 哈希的那个 Core 答得上来;广播里的 id 谁都能照抄。 */
  private async provesItself(address: string, { hub, token }: HubTarget): Promise<boolean> {
    const nonce = randomBytes(16).toString('hex');
    const answer = await fetch(`${address}/api/link/prove`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hub, nonce }), signal: AbortSignal.timeout(RELOCATE_LISTEN_MS),
    }).then((res) => res.json(), () => null) as { proof?: string } | null;
    return answer?.proof === proofOf(hashOf(token), nonce);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.relocateTimer) clearTimeout(this.relocateTimer);
    await this.extensions.close();
    await Promise.all([...this.worlds.keys()].map((id) => this.drop(id)));
  }
}

/** 装在这台机器上的一个 World:没人用时是一条占位的连接,有人用时是一个子进程。 */
class HubWorld {
  private readonly hash: string;
  private peer: LinkPeer | null = null;
  private child: ChildProcess | null = null;
  /** 正在起的那次;Core 重复发 `wake` 时共用。 */
  private waking: Promise<never> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryMs = RETRY_FIRST_MS;
  private stopped = false;
  private linkState: HubLinkState = 'connecting';
  private detail = '';
  /** 每次重来加一,旧的那一轮回来时据此认出自己过期了。 */
  private epoch = 0;

  constructor(private readonly hub: Hub, private readonly pkg: LinkedPackage) {
    this.hash = contentHash(JSON.stringify(pkg.decl));
    void this.sleep();
  }

  private get log(): Logger { return this.hub.log.child(this.pkg.decl.id); }

  info(): HubWorldInfo {
    const { id, label, package: { name, version } } = this.pkg.decl;
    return { id, label, package: { name, version }, state: this.linkState, running: this.child !== null, ...(this.detail ? { detail: this.detail } : {}) };
  }

  private setState(state: HubLinkState, detail = ''): void {
    this.linkState = state;
    this.detail = detail;
    // 构造期间 hub 还没有登记这一个
    queueMicrotask(() => this.hub.noteState());
  }

  /** 换了 Core:停掉本体,重新接。 */
  async restart(): Promise<void> {
    await this.halt();
    if (!this.stopped) void this.sleep();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.halt();
  }

  private async halt(): Promise<void> {
    this.epoch++;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryMs = RETRY_FIRST_MS;
    this.peer?.close('stopped');
    const { child } = this;
    if (!child) return;
    if (child.connected) child.disconnect();
    if (await waitExit(child, EXIT_WAIT_MS)) return;
    this.log.warn('本体没有自己退出,终止它');
    child.kill('SIGKILL');
    await waitExit(child, EXIT_WAIT_MS);
  }

  /** 地址变了:马上用新的重试。 */
  moved(): void {
    if (this.child?.connected) { this.child.send({ url: this.hub.url }); return; }
    if (!this.retryTimer) return;
    clearTimeout(this.retryTimer);
    this.retryMs = RETRY_FIRST_MS;
    void this.sleep();
  }

  private later(delayMs: number): void {
    if (this.stopped) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.sleep(); }, delayMs);
  }

  // ── 占位的连接 ────────────────────────────────────────────────────

  private async sleep(): Promise<void> {
    const { url, token } = this.hub;
    const { epoch } = this;
    if (!url || !token) { this.setState('offline', linkText(this.hub.options.language).notPaired); return; }
    let transport: LinkTransport;
    try {
      transport = await webSocketLink({ url })();
    } catch (err) {
      if (epoch === this.epoch) this.lost(errorText(err));
      return;
    }
    if (epoch !== this.epoch || this.stopped) { transport.close('stopped'); return; }
    let rejected: LinkRejectCode | null = null;
    const greeting = setTimeout(() => peer.close(`${HELLO_TIMEOUT_MS / 1000} 秒没有等到 welcome`), HELLO_TIMEOUT_MS);
    const peer: LinkPeer = new LinkPeer(transport, {
      request: (method, params) => this.answer(method as keyof CoreRequests, params),
      note: () => undefined,
      frame: (frame) => {
        if (frame.t === 'need-decl') peer.send({ t: 'decl', hash: this.hash, decl: this.pkg.decl });
        else if (frame.t === 'welcome') {
          clearTimeout(greeting);
          this.retryMs = RETRY_FIRST_MS;
          this.setState('online');
        } else if (frame.t === 'reject') {
          rejected = frame.code;
          this.setState('rejected', frame.message);
          peer.close(frame.code);
        }
      },
      closed: (reason) => {
        clearTimeout(greeting);
        if (this.peer !== peer) return;
        this.peer = null;
        // 本体接上了,把这一条顶掉;之后看它的
        if (this.child || epoch !== this.epoch) return;
        if (rejected === 'token') return;
        if (rejected) this.later(REJECTED_RETRY_MS);
        else this.lost(reason);
      },
    });
    this.peer = peer;
    peer.send({
      t: 'hello', link: LINK_VERSION, token, world: this.pkg.decl.id, instance: `hub-${this.hash}`, decl: { hash: this.hash }, asleep: true,
    });
  }

  private lost(reason: string): void {
    this.setState('offline', reason);
    this.later(this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
  }

  private async answer(method: keyof CoreRequests, params: unknown): Promise<unknown> {
    switch (method) {
      case 'wake': return this.waking ??= this.wake();
      case 'asset': {
        const { hash } = params as CoreRequests['asset'][0];
        const { client, style, icon } = readLinkPackage(this.pkg.pkgDir).assets;
        const bytes = [client, style, icon?.bytes].find((candidate) => candidate && contentHash(candidate) === hash);
        if (!bytes) throw new Error(`没有资产 ${hash}`);
        return bytes;
      }
      case 'pick-path': {
        const { options, language } = params as CoreRequests['pick-path'][0];
        return nativePathPicker.pick(parsePathPickerOptions(options, language), language);
      }
      default: throw new Error(`本体没有在运行,做不了 ${method}`);
    }
  }

  // ── 本体的进程 ────────────────────────────────────────────────────

  /** 起本体。它接上之后占位的连接被顶掉,这个请求随之了结;没接上就退出时抛错。 */
  private wake(): Promise<never> {
    const { pkg, hub, epoch } = this;
    const child = forkBody({ mode: 'socket', pkgDir: pkg.pkgDir, dirs: hub.dirs, url: hub.url!, declHash: this.hash }, { token: hub.token! });
    this.child = child;
    let last = '';
    logChildStdio(child, this.log);
    child.stderr?.on('data', (data: Buffer) => { last = (last + data.toString()).slice(-2000); });
    child.on('message', (message: { state?: string; message?: string; code?: LinkRejectCode }) => {
      if (this.child !== child) return;
      if (message.state === 'online') this.setState('online');
      else if (message.state === 'offline') this.setState('offline', message.message);
      else if (message.state === 'rejected') {
        this.setState('rejected', message.message);
        child.disconnect();
      }
    });
    return new Promise((_resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => {
        this.child = null;
        this.waking = null;
        const detail = last.trim().split('\n').at(-1) ?? '';
        reject(new Error(`本体的进程退出了(退出码 ${code})${detail ? `:${detail}` : ''}`));
        // 占位的那条还在:本体没接上就退出了,原因已经经它报给 Core
        if (epoch !== this.epoch || this.peer) return;
        if (this.linkState === 'rejected') { this.later(REJECTED_RETRY_MS); return; }
        if (code === 0) { void this.sleep(); return; }
        this.log.error(`本体的进程意外退出(退出码 ${code}),${CRASH_DELAY_MS / 1000} 秒后再接上`);
        this.setState('offline', detail);
        this.later(CRASH_DELAY_MS);
      });
    });
  }
}
