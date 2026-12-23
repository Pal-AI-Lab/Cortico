/** Node 一侧的两种传输:Core 收下的 WebSocket 连接,以及父子进程的 IPC 通道(`serialization: 'advanced'`)。 */
import type { ChildProcess } from 'node:child_process';
import type { WebSocket } from 'ws';
import type { LinkTransport } from './peer.ts';

export function acceptedSocket(ws: WebSocket): LinkTransport {
  const transport: LinkTransport = {
    send: (data) => { if (ws.readyState === ws.OPEN) ws.send(data); },
    close: (reason) => { try { ws.close(1000, reason.slice(0, 40)); } catch { ws.terminate(); } },
    onMessage: null,
    onClose: null,
  };
  ws.on('message', (data, binary) => {
    const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
    // 复制一份:ws 会复用它的收包缓冲
    transport.onMessage?.(binary ? new Uint8Array(bytes) : bytes.toString('utf8'));
  });
  ws.on('close', (code, reason) => transport.onClose?.(reason.toString('utf8') || `connection closed (${code})`));
  ws.on('error', () => { /* 随后有 close */ });
  return transport;
}

type Channel = Pick<NodeJS.Process, 'on'> & { send?: (message: unknown) => unknown; connected?: boolean };

function channel(end: Channel, close: () => void): LinkTransport {
  const transport: LinkTransport = {
    send: (data) => { if (end.connected) end.send?.(data); },
    close,
    onMessage: null,
    onClose: null,
  };
  end.on('message', (data: unknown) => {
    if (typeof data === 'string') transport.onMessage?.(data);
    else if (data instanceof Uint8Array) transport.onMessage?.(data);
  });
  end.on('disconnect', () => transport.onClose?.('process channel closed'));
  return transport;
}

/** 父进程这头。关掉只断通道,收进程由起它的一方做。 */
export function childLink(child: ChildProcess): LinkTransport {
  return channel(child as unknown as Channel, () => { if (child.connected) child.disconnect(); });
}

/** 子进程这头。 */
export function parentLink(): LinkTransport {
  return channel(process as unknown as Channel, () => { if (process.connected) process.disconnect(); });
}
