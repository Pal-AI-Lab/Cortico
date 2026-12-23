/** Cortico Link 的状态(`GET /api/link`)在浏览器一侧的形状、轮询与叫法。 */
import { get } from './api.ts';
import type { Lifecycle } from './lifecycle.ts';
import { S } from './strings.ts';

/** 配对过的一台设备;与 `src/web/server.ts` 的 `WebAppLinkHub` 同形。 */
export interface LinkHubView {
  id: string;
  app: { id: string; name: string; version: string };
  device: string;
  pairedAt: string;
  worlds: string[];
  connected: boolean;
}

/** 经 Link 挂着的一个 World;本体就在 Core 这台机器上时没有 `hub`。 */
export interface LinkWorldView {
  id: string;
  package: { name: string; version: string };
  connected: boolean;
  hub?: { id: string; app: string; device: string };
}

export interface LinkStateView {
  enabled: boolean;
  port: number;
  listening: boolean;
  addresses: string[];
  /** 现在有没有有效的配对码。 */
  pairing: boolean;
  hubs: LinkHubView[];
  worlds: LinkWorldView[];
}

/** 不在扩展目录里、由别处的 App 带来的 World。 */
export type RemoteWorldView = LinkWorldView & { hub: NonNullable<LinkWorldView['hub']> };

export const remoteWorlds = (state: LinkStateView): RemoteWorldView[] =>
  state.worlds.filter((world): world is RemoteWorldView => world.hub !== undefined);

/** 设备在界面上的叫法。没配对、经本机端口连上来的 App 在 Core 这台机器上,id 是 `local`。 */
export function deviceName(hub: { id: string; device: string; app: string }): string {
  return hub.id === 'local' ? S.thisComputer : hub.device || hub.app || S.unnamedDevice;
}

export const linkIconUrl = (world: LinkWorldView): string =>
  `/api/link/worlds/${encodeURIComponent(world.id)}/icon?v=${encodeURIComponent(world.package.version)}`;

const POLL_MS = 3000;

export interface LinkWatch {
  refresh(): Promise<void>;
  /** 刚改过服务端的状态:还在路上的读取作废,下一次读到的无论变没变都交出去。 */
  invalidate(): void;
}

/**
 * 轮询 Link 状态,与上次不同才交给 `onState`。页面隐藏或 `wanted` 为假时不取,同一时间只有一个请求。
 * 第一次读取由调用方用 `refresh()` 发起。
 */
export function watchLink(doc: Document, lifecycle: Lifecycle, opts: {
  onState(state: LinkStateView): void;
  onError(err: unknown): void;
  wanted?(): boolean;
}): LinkWatch {
  const { signal } = lifecycle;
  let round = 0;
  let last = '';
  let pending: Promise<void> | null = null;
  const read = async (): Promise<void> => {
    const own = round;
    try {
      const state = await get<LinkStateView>('/api/link', { signal });
      const text = JSON.stringify(state);
      if (signal.aborted || own !== round || text === last) return;
      last = text;
      opts.onState(state);
    } catch (err) {
      if (signal.aborted || own !== round) return;
      last = '';
      opts.onError(err);
    }
  };
  const refresh = (): Promise<void> => {
    if (pending) return pending;
    const own = read().finally(() => { if (pending === own) pending = null; });
    return pending = own;
  };
  lifecycle.interval(() => { if (!doc.hidden && (opts.wanted?.() ?? true)) void refresh(); }, POLL_MS);
  return { refresh, invalidate: () => { round++; last = ''; pending = null; } };
}
