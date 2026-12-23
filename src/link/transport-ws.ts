/** 用全局的 `WebSocket` 连到 Core;浏览器与 Node 22 都有它。不引用 Node 的模块。 */
import type { LinkTransport } from './peer.ts';

/** 建连的期限;系统自己的连接超时可以长到两分钟。 */
const OPEN_TIMEOUT_MS = 10_000;

/** 给 `runLinkBody` 的 `connect`:每次调用开一条新的连接,打开后才返回。`url` 可以是函数,地址变了时下次重连用新的。 */
export function webSocketLink(options: { url: string | (() => string) }): () => Promise<LinkTransport> {
  return () => new Promise((resolve, reject) => {
    const url = typeof options.url === 'function' ? options.url() : options.url;
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    let settled = false;
    const transport: LinkTransport = {
      send: (data) => { if (socket.readyState === WebSocket.OPEN) socket.send(data as string | Uint8Array<ArrayBuffer>); },
      close: (reason) => { try { socket.close(1000, reason.slice(0, 40)); } catch { /* 已经关了 */ } },
      onMessage: null,
      onClose: null,
    };
    const timer = setTimeout(() => { fail(`${OPEN_TIMEOUT_MS / 1000} 秒没有连上 ${url}`); socket.close(); }, OPEN_TIMEOUT_MS);
    const fail = (reason: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(reason));
    };
    socket.onopen = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(transport);
    };
    socket.onmessage = ({ data }: { data: unknown }) => {
      transport.onMessage?.(typeof data === 'string' ? data : new Uint8Array(data as ArrayBuffer));
    };
    socket.onerror = () => fail(`连不上 ${url}`);
    socket.onclose = ({ reason, code }: { reason: string; code: number }) => {
      fail(`连不上 ${url}(${code})`);
      transport.onClose?.(reason || `connection closed (${code})`);
    };
  });
}
