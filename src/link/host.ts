/**
 * Core 一侧的 Link 入口:给收到的连接握手,认出它是哪台设备上的哪个 World,把它接到对应的 `LinkedWorld`。
 * 存一份见过的声明与面板产物,本体不在线时页面和工具表照样有。同机、声明支持 Link 的扩展包也走这里,只是
 * 本体由 `LocalBody` 起。
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger, WorldLifecycleEvent } from '../core/types.ts';
import { LocalizedError, type Language } from '../core/language.ts';
import { readTextFile } from '../core/util.ts';
import type { ExtensionWebUiAsset } from '../extensions/manifest.ts';
import { pageIdFor } from '../web/shared/webui-protocol.ts';
import type { WorldDefinition, WorldSection } from '../world.ts';
import { advertise } from './discovery.ts';
import { LinkedWorld, type KnownState } from './linked-world.ts';
import { Pairing, type LinkHub, type PairFailure } from './pairing.ts';
import { retryBusy } from '../core/fs-busy.ts';
import { LinkPeer, type LinkTransport } from './peer.ts';
import { LocalBody } from './process.ts';
import {
  declarationProblem, HELLO_TIMEOUT_MS, LINK_VERSION, linkCompatible, WORLD_ID,
  type BodyNotes, type BodyRequests, type LinkDeclaration, type LinkFrame, type LinkHello, type LinkRejectCode,
} from './protocol.ts';
import { linkText } from './strings.ts';

/** 装配层里 Link 用到的几件事。 */
export interface LinkAssembly {
  has(id: string): boolean;
  /** 配置里写没写启用;没有这个 World 的配置时为 undefined。 */
  enabled(id: string): boolean | undefined;
  /** `enable`:配置里还没有这个 World 时要不要启用。 */
  add(definition: WorldDefinition<WorldSection>, enable: boolean): Promise<void>;
  /** 换掉同 id 的定义;启用着的停下旧实例再起新的,`report` 时告诉 Persona 它重启了。 */
  replace(definition: WorldDefinition<WorldSection>, report: boolean): Promise<void>;
  /** 停用并拿掉。 */
  remove(id: string): Promise<void>;
}

export interface LinkHostOptions {
  /** `<dataDir>/link`。 */
  dir: string;
  /** 部署配置的语言,每次现读。 */
  language(): Language;
  timezone: string;
  version: string;
  botName(): string;
  /** 是不是这份部署的登录态;本机的程序拿它当 token。 */
  isLoginToken(token: string): boolean;
  /** 本机的程序打开 WebUI 服务用的地址与凭据;没开时为 null。 */
  api(): { url: string; headers: Record<string, string> } | null;
  /** 定义在 Core 建好之前就要给装配层,日志到用时才取。 */
  log(): Logger;
  lifecycle(event: WorldLifecycleEvent): void;
}

/** 一个 World 现在在哪、连没连着。 */
export interface LinkedWorldInfo {
  id: string;
  package: LinkDeclaration['package'];
  connected: boolean;
  /** 是那台设备上的 App 自己的 World,不是它装的扩展。 */
  appWorld?: true;
  /** 所在的设备;在 Core 这台机器上的缺席。 */
  hub?: { id: string; app: string; device: string };
}

/** 同时在握手、还没认出来的连接的上限。 */
const GREETINGS_MAX = 16;

/** 经本机端口连上来的、或带着本机登录态的本体算在这个名下。 */
export const LOCAL_HUB: LinkHub = { id: 'local', app: { id: 'local', name: '', version: '' }, device: '', pairedAt: '' };

interface Entry {
  world: LinkedWorld;
  hub: LinkHub | null;
  hash: string;
  peer: LinkPeer | null;
  assets: { client?: Uint8Array; style?: Uint8Array };
  /** 给 WebUI 的那份,产物换了才重建:WebUI 按对象记着算过的地址。 */
  webUiAsset: ExtensionWebUiAsset | null;
  /** App 自己的那个 World:第一次见到时启用。 */
  appWorld: boolean;
  known?: KnownState;
}

interface StoredWorld { hash: string; hub: string; appWorld: boolean; decl: LinkDeclaration; known?: KnownState }

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * 这台设备能不能接这个 World:本来就在它名下;或者现在的那台没连着,而它是同一个 App 后来才配对的——手机重装、
 * 清了数据或换了一部之后,原来那台不会再回来,配对码又是人刚给的。先配对的那台之后再连上来不能拿回去。
 */
function holds(hub: LinkHub | null, { hub: holder, world }: Entry): boolean {
  if (holder?.id === hub?.id) return true;
  return holder !== null && hub !== null && holder.app.id === hub.app.id && !world.connected && hub.pairedAt > holder.pairedAt;
}

/** 握手的字段都是对方写的,用之前先看类型。 */
function wellFormed({ link, world, instance, decl, token }: LinkHello): boolean {
  return typeof link === 'string' && typeof world === 'string' && WORLD_ID.test(world) && typeof instance === 'string'
    && typeof decl?.hash === 'string' && (token === undefined || typeof token === 'string');
}

export class LinkHost {
  /** 这次进程的 id。 */
  readonly session = randomBytes(8).toString('hex');
  /** 这份部署的 id,第一次用到时生成,之后不变。 */
  get coreId(): string { return this.opened.coreId; }
  get pairing(): Pairing { return this.opened.pairing; }
  private files: { coreId: string; pairing: Pairing } | null = null;
  private readonly entries = new Map<string, Entry>();
  private assembly: LinkAssembly | null = null;
  private readonly peers = new Map<LinkPeer, string>();
  private stopAdvertising: (() => void) | null = null;
  private greetings = 0;
  private parting = false;

  constructor(private readonly options: LinkHostOptions) {}

  /** 第一次用到时才读写磁盘:那时启动流程已经拿到数据目录的锁。 */
  private get opened(): { coreId: string; pairing: Pairing } {
    if (this.files) return this.files;
    const { dir } = this.options;
    mkdirSync(join(dir, 'worlds'), { recursive: true });
    const idFile = join(dir, 'core.json');
    let coreId: string;
    if (existsSync(idFile)) {
      coreId = (JSON.parse(readTextFile(idFile)) as { id: string }).id;
    } else {
      coreId = randomBytes(8).toString('hex');
      // 写到一半断电会留下读不出的文件,换上去的总是完整的
      writeFileSync(`${idFile}.tmp`, JSON.stringify({ id: coreId }));
      retryBusy(() => renameSync(`${idFile}.tmp`, idFile));
    }
    this.files = { coreId, pairing: new Pairing(join(dir, 'hubs.json'), this.options.log()) };
    return this.files;
  }

  /** 接上装配层:本机启用着的先起进程,以前见过的别处的 World 登记回来,它们的本体随后自己连回来。`core.start()` 之前调。 */
  async bind(assembly: LinkAssembly): Promise<void> {
    this.assembly = assembly;
    for (const { world, hub } of this.entries.values()) if (!hub && assembly.enabled(world.id)) world.prewarm();
    const dir = join(this.options.dir, 'worlds');
    if (!existsSync(dir)) return;
    const hubs = new Map(this.pairing.hubs().map((hub) => [hub.id, hub]));
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
      try {
        const { decl, hash, hub: hubId, appWorld, known } = JSON.parse(readTextFile(join(dir, file))) as StoredWorld;
        const hub = hubId === LOCAL_HUB.id ? LOCAL_HUB : hubs.get(hubId);
        if (!hub || assembly.has(decl.id) || declarationProblem(decl)) { rmSync(join(dir, file)); continue; }
        const entry = this.track(decl, hash, hub, appWorld, known);
        this.readAssets(entry);
        await assembly.add(entry.world.definition(), appWorld);
      } catch (err) {
        this.options.log().warn('存下的 World 声明读不出,跳过', { file, err });
      }
    }
  }

  // ── 同机的包 ──────────────────────────────────────────────────────

  /** 一个声明支持 Link、装在 Core 这台机器上的包;返回给装配层的定义。 */
  local(pkgDir: string, decl: LinkDeclaration): WorldDefinition<WorldSection> {
    const log = () => this.options.log().child(decl.id);
    const supervisor = new LocalBody({
      pkgDir, label: decl.label, log,
      accept: (transport) => this.accept(transport, { local: decl.id }),
    });
    const world: LinkedWorld = new LinkedWorld({ ...this.worldOptions(), decl, log, supervisor });
    this.entries.set(decl.id, { world, hub: null, hash: '', peer: null, assets: {}, webUiAsset: null, appWorld: false });
    return world.definition();
  }

  /** 同机的包卸载或换版本之后不再认它。 */
  forgetLocal(id: string): void {
    if (this.entries.get(id)?.hub === null) this.entries.delete(id);
  }

  private worldOptions() {
    const { dir, timezone, language, botName, lifecycle } = this.options;
    return { dir, timezone, language, botName, lifecycle };
  }

  // ── 连接 ──────────────────────────────────────────────────────────

  /**
   * 给一条连接握手。`local`:它是这个 World 的子进程;`trusted`:来自本机端口,可以不带 token。
   * 接上之后返回;被拒绝、超时或中途断开时抛错。
   */
  accept(transport: LinkTransport, from: { local?: string; trusted?: boolean }): Promise<void> {
    // 自己起的子进程不算在内
    const counted = from.local === undefined ? 1 : 0;
    if (this.parting || (counted && this.greetings >= GREETINGS_MAX)) {
      transport.close('busy');
      return Promise.reject(new Error('正在关机,或者同时握手的连接太多'));
    }
    this.greetings += counted;
    return new Promise<void>((resolve, reject) => {
      let entry: Entry | null = null;
      let hello: LinkHello | null = null;
      const refuse = (code: LinkRejectCode, message: string): void => {
        peer.send({ t: 'reject', code, message });
        peer.close(code);
        reject(new Error(message));
      };
      const attach = (target: Entry, greeting: LinkHello, held: boolean): void => {
        clearTimeout(timer);
        entry = target;
        const previous = target.peer;
        target.peer = peer;
        if (previous) {
          previous.send({ t: 'reject', code: 'replaced', message: this.t.replaced });
          previous.close('replaced');
        }
        this.peers.set(peer, target.world.id);
        peer.send({
          t: 'welcome', session: this.session, resumed: greeting.resume?.session === this.session,
          enabled: target.world.mountedNow || (this.assembly?.enabled(target.world.id) ?? target.appWorld),
          core: { id: this.coreId, name: this.options.botName(), version: this.options.version, language: this.options.language(), timezone: this.options.timezone },
          ...(target.hub === null || target.hub === LOCAL_HUB ? { api: this.options.api() ?? undefined } : {}),
        });
        target.world.attach(peer, greeting.instance, { held, asleep: greeting.asleep === true });
        void this.fetchAssets(target);
      };
      /** 有新的一份声明时先接上连接,再让装配层挂上或换掉 World:挂上那一步就能启动本体、读到环境段。 */
      const settle = async (decl: LinkDeclaration | null): Promise<void> => {
        const greeting = hello!;
        const known = this.entries.get(greeting.world);
        const hub = hubOf(greeting);
        const problem = decl && declarationProblem(decl);
        if (problem) { refuse('bad-hello', this.t.badDeclaration(problem)); return; }
        // 等声明的这段时间里别的设备可能先占了
        if (known && !holds(hub, known)) { refuse('world-taken', this.t.worldTaken(greeting.world)); return; }
        if (known && known.hub?.id !== hub?.id) {
          this.options.log().info('同一个 App 重新配对过,World 归到新的设备名下', { world: greeting.world, from: known.hub?.id, to: hub?.id });
          known.hub = hub;
          this.store(known);
        }
        if (!decl) {
          attach(known!, greeting, false);
        } else {
          const { assembly } = this;
          if (!assembly) throw new Error('Core 还没有启动好');
          if (known) {
            known.world.redeclare(decl);
            known.hash = greeting.decl.hash;
          }
          const ranBefore = known?.world.ran ?? false;
          const target = known ?? this.track(decl, greeting.decl.hash, hub!, greeting.appWorld === true);
          try {
            this.store(target);
            attach(target, greeting, true);
            // Core 重启后第一次接上时换声明(换过语言、更新过应用)不算 World 重启
            if (known) await assembly.replace(target.world.definition(), ranBefore);
            else await assembly.add(target.world.definition(), target.appWorld);
          } catch (err) {
            // 没登记进装配层的不能留着:下次连上来会被当成见过的,World 却没人去启动
            if (!known) this.drop(greeting.world);
            throw err;
          }
        }
        this.entries.get(greeting.world)?.world.dismiss();
        resolve();
      };
      const hubOf = (greeting: LinkHello): LinkHub | null => {
        if (from.local !== undefined) return null;
        const { token } = greeting;
        return (token ? this.pairing.authorize(token) : null) ?? (from.trusted || (token && this.options.isLoginToken(token)) ? LOCAL_HUB : null);
      };
      const failed = (err: unknown): void => { peer.close(errorText(err)); reject(err instanceof Error ? err : new Error(String(err))); };
      const onHello = (frame: LinkFrame): void => {
        if (frame.t !== 'hello' || !wellFormed(frame)) { refuse('bad-hello', this.t.badHello); return; }
        hello = frame;
        if (!linkCompatible(frame.link)) { refuse('version', this.t.versionMismatch(frame.link, LINK_VERSION)); return; }
        const hub = hubOf(frame);
        if (from.local === undefined && !hub) { refuse('token', this.t.badToken); return; }
        peer.admit();
        const known = this.entries.get(frame.world);
        const taken = known ? !holds(hub, known) : from.local === undefined && (this.assembly?.has(frame.world) ?? true);
        if (taken || (from.local !== undefined && from.local !== frame.world)) { refuse('world-taken', this.t.worldTaken(frame.world)); return; }
        if (known && (known.hash === frame.decl.hash || known.hub === null)) { void settle(null).catch(failed); return; }
        peer.send({ t: 'need-decl' });
      };
      const peer: LinkPeer = new LinkPeer(transport, {
        request: (method, params) => {
          if (!entry) throw new Error('handshake is not finished');
          return entry.world.onRequest(method as keyof BodyRequests, params);
        },
        note: (method, params) => { if (entry?.peer === peer) entry.world.onNote(method as keyof BodyNotes, params); },
        frame: (frame) => {
          if (entry) { if (frame.t === 'push' && entry.peer === peer) entry.world.onPush(frame); return; }
          if (!hello) { onHello(frame); return; }
          if (frame.t !== 'decl' || frame.hash !== hello.decl.hash || frame.decl.id !== hello.world) { refuse('bad-hello', this.t.badHello); return; }
          void settle(frame.decl).catch(failed);
        },
        closed: (reason) => {
          clearTimeout(timer);
          this.peers.delete(peer);
          if (entry?.peer === peer) entry.peer = null;
          entry?.world.detach(peer);
          reject(new Error(reason));
        },
      }, { admitted: from.local !== undefined });
      const timer = setTimeout(() => refuse('bad-hello', this.t.badHello), HELLO_TIMEOUT_MS);
    }).finally(() => { this.greetings -= counted; });
  }

  private get t() { return linkText(this.options.language()); }

  private track(decl: LinkDeclaration, hash: string, hub: LinkHub, appWorld: boolean, known?: KnownState): Entry {
    const world: LinkedWorld = new LinkedWorld({
      ...this.worldOptions(), decl, log: () => this.options.log().child(decl.id),
      ...(hub === LOCAL_HUB ? {} : { place: () => (entry.hub!.device ? this.t.device(entry.hub!.device) : this.t.otherDevice) }),
      ...(known ? { known } : {}),
      remember: (state) => { entry.known = state; this.store(entry); },
    });
    const entry: Entry = { world, hub, hash, peer: null, assets: {}, webUiAsset: null, appWorld, ...(known ? { known } : {}) };
    this.entries.set(decl.id, entry);
    return entry;
  }

  private fileOf(id: string): string { return join(this.options.dir, 'worlds', `${id}.json`); }

  private store({ world, hub, hash, appWorld, known }: Entry): void {
    // 本机端口上第一次有本体连来时,目录还没人建过
    void this.opened;
    const stored: StoredWorld = { hash, hub: hub!.id, appWorld, decl: world.decl, ...(known ? { known } : {}) };
    writeFileSync(this.fileOf(world.id), JSON.stringify(stored));
  }

  // ── 面板产物 ──────────────────────────────────────────────────────

  private assetFile(hash: string): string { return join(this.options.dir, 'assets', hash); }

  private readAssets(entry: Entry): void {
    const { package: { name, version }, assets: { client, style } } = entry.world.decl;
    for (const [kind, asset] of [['client', client], ['style', style]] as const) {
      if (asset && existsSync(this.assetFile(asset.hash))) entry.assets[kind] = new Uint8Array(readFileSync(this.assetFile(asset.hash)));
    }
    entry.webUiAsset = client && entry.assets.client ? {
      pageId: pageIdFor('world', entry.world.id),
      packageName: name,
      // 同一个版本号重新构建过时地址也要变
      version: `${version}-${client.hash.slice(0, 8)}`,
      jsFile: 'webui.js',
      jsBytes: Buffer.from(entry.assets.client),
      ...(entry.assets.style ? { cssFile: 'webui.css', cssBytes: Buffer.from(entry.assets.style) } : {}),
    } : null;
  }

  /** 存着的产物不全时向本体要;同机的包直接读包里的文件,不走这里。 */
  private async fetchAssets(entry: Entry): Promise<void> {
    if (!entry.hub) return;
    entry.assets = {};
    this.readAssets(entry);
    const { client, style, icon } = entry.world.decl.assets;
    for (const asset of [client, style, icon]) {
      if (!asset || existsSync(this.assetFile(asset.hash))) continue;
      try {
        const bytes = await entry.world.asset(asset.hash);
        mkdirSync(join(this.options.dir, 'assets'), { recursive: true });
        writeFileSync(this.assetFile(asset.hash), bytes);
      } catch (err) {
        this.options.log().warn('面板产物没有取到,连上后再取', { world: entry.world.id, err });
        return;
      }
    }
    this.readAssets(entry);
  }

  webUiAssets(): ExtensionWebUiAsset[] {
    return [...this.entries.values()].flatMap(({ webUiAsset }) => webUiAsset ?? []);
  }

  /** 图标的字节;没有或还没取到时为 null。 */
  icon(id: string): { bytes: Buffer; mime: string } | null {
    const icon = this.entries.get(id)?.world.decl.assets.icon;
    if (!icon || !existsSync(this.assetFile(icon.hash))) return null;
    return { bytes: readFileSync(this.assetFile(icon.hash)), mime: icon.mime };
  }

  // ── 设备 ──────────────────────────────────────────────────────────

  info(): { id: string; name: string; link: string; version: string; pairing: boolean } {
    return { id: this.coreId, name: this.options.botName(), link: LINK_VERSION, version: this.options.version, pairing: this.pairing.open };
  }

  /** 远程端口开着时在局域网里广播;只监听回环地址时不广播。 */
  listening(port: number | null, host: string | undefined): void {
    this.stopAdvertising?.();
    this.stopAdvertising = port === null || host === '127.0.0.1' || host === '::1' || host === 'localhost' ? null
      : advertise({ id: this.coreId, name: this.options.botName(), port }, this.options.log());
  }

  pair(body: { code: string; app: LinkHub['app']; device: string }): { token: string; hub: string } | { failed: PairFailure } {
    const out = this.pairing.redeem(body.code, body.app, body.device);
    if ('failed' in out) return out;
    this.options.log().info(`配对了一台设备:${body.app.name}(${body.device})`);
    return { token: out.token, hub: out.hub.id };
  }

  /** 经 Link 挂着的 World;同机的也在内。 */
  worlds(): LinkedWorldInfo[] {
    return [...this.entries.values()].map(({ world, hub, appWorld }) => ({
      id: world.id, package: world.decl.package, connected: world.connected, ...(appWorld ? { appWorld } : {}),
      ...(hub ? { hub: { id: hub.id, app: hub.app.name, device: hub.device } } : {}),
    }));
  }

  hubs(): Array<LinkHub & { worlds: string[]; connected: boolean }> {
    return this.pairing.hubs().map((hub) => {
      const entries = [...this.entries.values()].filter((entry) => entry.hub?.id === hub.id);
      return { ...hub, worlds: entries.map((entry) => entry.world.id), connected: entries.some((entry) => entry.world.connected) };
    });
  }

  prove(hub: string, nonce: string): string | null { return this.pairing.prove(hub, nonce); }

  /** 移除一台设备:它的 token 失效,连接当场断开,它名下的 World 拿掉。 */
  async removeHub(id: string): Promise<void> {
    if (!this.pairing.remove(id)) throw new LocalizedError((language) => linkText(language).badToken, 404);
    const entries = [...this.entries.values()].filter((entry) => entry.hub?.id === id);
    for (const { peer } of entries) this.turnAway(peer, 'token');
    for (const { world } of entries) await this.removeWorld(world.id);
  }

  private turnAway(peer: LinkPeer | null, code: LinkRejectCode): void {
    peer?.send({ t: 'reject', code, message: this.t.badToken });
    peer?.close(code);
  }

  /** 拿掉别处的一个 World;那边卸载了包,或者设备被移除。 */
  async removeWorld(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry?.hub) throw new LocalizedError((language) => linkText(language).offlinePanel(id), 404);
    this.turnAway(entry.peer, 'world-taken');
    await this.assembly?.remove(id);
    this.drop(id);
  }

  private drop(id: string): void {
    this.entries.delete(id);
    rmSync(this.fileOf(id), { force: true });
  }

  worldOf(id: string): LinkedWorld | undefined { return this.entries.get(id)?.world; }

  /** 配置或暂停状态刚变:当场告诉连着的本体,不等下一次比对。 */
  sync(): void { for (const { world } of this.entries.values()) world.sync(); }

  /** 关机流程停 World 之前调:断开别处的本体,不让它们停,也不再收新的连接。 */
  part(): void { this.parting = true; for (const { world } of this.entries.values()) world.part(); }

  close(): void { for (const peer of [...this.peers.keys()]) peer.close('Core is shutting down'); }
}
