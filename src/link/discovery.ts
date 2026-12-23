/**
 * 局域网里互相找:Core 打开远程端口时用 mDNS/DNS-SD 广播一条 `_cortico-link._tcp`,Hub 和 App 照它填地址。
 * 发现只替人省去填地址,不当身份用;连上之后按配对时存的 Core id 认。
 */
import { hostname } from 'node:os';
import { Bonjour } from 'bonjour-service';
import type { Logger } from '../core/types.ts';
import { LINK_PATH, LINK_VERSION } from './protocol.ts';

/** DNS-SD 的服务类型,写出来是 `_cortico-link._tcp`。 */
export const LINK_SERVICE = 'cortico-link';
/** DNS-SD 实例名的上限(字节)。 */
const INSTANCE_NAME_BYTES = 63;

export interface FoundCore {
  id: string;
  name: string;
  link: string;
  /** `主机:端口`,IPv4 在前。 */
  addresses: string[];
}

/** 名字按 UTF-8 截到实例名的上限,不切开一个字符。 */
function instanceName(name: string): string {
  let out = '';
  for (const char of name) {
    if (Buffer.byteLength(out + char) > INSTANCE_NAME_BYTES) break;
    out += char;
  }
  return out;
}

/** 测试把它限制在回环网卡和别的端口上。 */
export type MdnsOptions = Record<string, unknown>;

/** 开始广播,返回停止。广播失败只记日志:手填地址照样能连。 */
export function advertise(core: { id: string; name: string; port: number }, log: Logger, options: MdnsOptions = {}): () => void {
  const failed = (err: unknown): void => { log.warn('局域网广播没有成功,别的设备要手填地址', { err }); };
  const bonjour = new Bonjour(options, failed);
  // 实例名带上 id 的一段:同一台机器上可以有几个同名的 Bot,重名时 bonjour-service 会直接报错
  bonjour.publish({
    name: instanceName(`${core.name} (${hostname()}) ${core.id.slice(0, 4)}`), type: LINK_SERVICE, port: core.port,
    probe: false, txt: { id: core.id, name: core.name, link: LINK_VERSION, path: LINK_PATH },
  }).on('error', failed);
  return () => bonjour.unpublishAll(() => bonjour.destroy());
}

/** 听 `waitMs` 这么久,返回局域网里找到的 Core。 */
export async function findCores(waitMs: number, options: MdnsOptions = {}): Promise<FoundCore[]> {
  const found = new Map<string, FoundCore>();
  const bonjour = new Bonjour(options, () => undefined);
  const browser = bonjour.find({ type: LINK_SERVICE }, ({ txt, addresses, port }) => {
    const { id, name, link } = (txt ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || typeof link !== 'string') return;
    const sorted = [...addresses ?? []].filter((address) => !address.startsWith('fe80')).sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')));
    found.set(id, { id, name: typeof name === 'string' ? name : id, link, addresses: sorted.map((address) => `${address.includes(':') ? `[${address}]` : address}:${port}`) });
  });
  await new Promise((done) => setTimeout(done, waitMs));
  browser.stop();
  bonjour.destroy();
  return [...found.values()];
}
