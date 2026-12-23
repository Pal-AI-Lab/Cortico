/**
 * 一条 Link 连接的一端:编解码、请求与回执、通知、心跳。Core 一侧与本体一侧共用,不含握手与补发。
 * 不引用 Node 的模块。
 */
import { MESSAGE_LIMIT_BYTES, PING_IDLE_MS, SILENCE_LIMIT_MS, type LinkFrame } from './protocol.ts';

/** 握手认出对方之前一条消息最多这么长:只该有 `hello`。 */
const GREETING_LIMIT = 64 * 1024;

/** 能双向送文本帧和二进制帧的通道。`onMessage`、`onClose` 由 `LinkPeer` 接上。 */
export interface LinkTransport {
  send(data: string | Uint8Array): void;
  close(reason: string): void;
  onMessage: ((data: string | Uint8Array) => void) | null;
  onClose: ((reason: string) => void) | null;
}

/** 编码一帧:值里的字节各自成一个二进制帧,排在引用它的文本帧前面。 */
export function encodeFrame(frame: LinkFrame, nextBin: () => number): Array<string | Uint8Array> {
  const out: Array<string | Uint8Array> = [];
  const text = JSON.stringify(frame, function (this: Record<string, unknown>, key, value: unknown) {
    // Buffer 有自己的 toJSON,到这里已经被换过;原值从持有它的对象上取
    const raw = this[key];
    if (!(raw instanceof Uint8Array)) return value;
    const id = nextBin();
    const framed = new Uint8Array(4 + raw.byteLength);
    new DataView(framed.buffer).setUint32(0, id, true);
    framed.set(raw, 4);
    out.push(framed);
    return { $bin: id };
  });
  out.push(text);
  return out;
}

/** 收二进制帧并在随后的文本帧里换回字节。 */
export class FrameDecoder {
  private readonly bins = new Map<number, Uint8Array>();
  /** 收下了、还没有文本帧引用的字节。 */
  private held = 0;

  binary(data: Uint8Array): void {
    if (data.byteLength < 4) throw new Error('binary frame shorter than its id');
    this.held += data.byteLength;
    if (this.held > MESSAGE_LIMIT_BYTES) throw new Error('too many bytes without a message using them');
    const id = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true);
    this.bins.set(id, data.subarray(4));
  }

  text(data: string): LinkFrame {
    return JSON.parse(data, (_key, value: unknown) => {
      const id = value !== null && typeof value === 'object' ? (value as { $bin?: unknown }).$bin : undefined;
      if (typeof id !== 'number') return value;
      const bytes = this.bins.get(id);
      if (!bytes) throw new Error(`binary frame ${id} is missing`);
      this.bins.delete(id);
      this.held -= bytes.byteLength + 4;
      return bytes;
    }) as LinkFrame;
  }
}

/** 连接断了,请求没有等到回执。 */
export class LinkClosedError extends Error {}
/** 对端执行时抛的错;`message` 是它给的文字。 */
export class LinkRemoteError extends Error {}

export interface LinkPeerHandlers {
  request(method: string, params: unknown, id: number): unknown;
  note(method: string, params: unknown): void;
  /** 请求、回执、通知、心跳以外的帧。 */
  frame(frame: LinkFrame): void;
  closed(reason: string): void;
}

interface Pending { resolve(value: unknown): void; reject(err: Error): void; timer: ReturnType<typeof setTimeout> | null }

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class LinkPeer {
  private readonly decoder = new FrameDecoder();
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private nextBinId = 1;
  private lastSentAt = Date.now();
  private lastHeardAt = Date.now();
  private readonly beat: ReturnType<typeof setInterval>;
  private open = true;
  /** 对方已经认出来了;在那之前只收短的文本帧。 */
  private admitted: boolean;

  constructor(private readonly transport: LinkTransport, private readonly handlers: LinkPeerHandlers, { admitted = true } = {}) {
    this.admitted = admitted;
    transport.onMessage = (data) => this.receive(data);
    transport.onClose = (reason) => this.finish(reason);
    this.beat = setInterval(() => this.checkBeat(), PING_IDLE_MS / 2);
    (this.beat as { unref?: () => void }).unref?.();
  }

  get connected(): boolean { return this.open; }

  admit(): void { this.admitted = true; }

  send(frame: LinkFrame): void {
    if (!this.open) return;
    this.lastSentAt = Date.now();
    for (const part of encodeFrame(frame, () => this.nextBinId++)) this.transport.send(part);
  }

  note(method: string, params: unknown): void {
    this.send({ t: 'note', m: method, p: params });
  }

  /**
   * 发请求并等回执。连接断开时以 `LinkClosedError` 失败;对端抛错时以 `LinkRemoteError` 失败;`timeoutMs` 到期时失败,
   * 之后到的回执丢弃。`signal` 触发时给对端发一条 `cancel`,照样等它的回执。
   */
  request(method: string, params: unknown, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<unknown> {
    if (!this.open) return Promise.reject(new LinkClosedError('not connected'));
    const id = this.nextId++;
    const { timeoutMs, signal } = options;
    return new Promise<unknown>((resolve, reject) => {
      const timer = timeoutMs === undefined ? null : setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`no reply to ${method} within ${timeoutMs / 1000}s`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ t: 'req', id, m: method, p: params });
      if (!signal) return;
      const cancel = (): void => { if (this.pending.has(id)) this.note('cancel', { id }); };
      if (signal.aborted) cancel();
      else signal.addEventListener('abort', cancel, { once: true });
    });
  }

  close(reason: string): void {
    if (!this.open) return;
    this.transport.close(reason);
    this.finish(reason);
  }

  private finish(reason: string): void {
    if (!this.open) return;
    this.open = false;
    clearInterval(this.beat);
    for (const [, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new LinkClosedError(reason));
    }
    this.pending.clear();
    this.handlers.closed(reason);
  }

  private checkBeat(): void {
    const now = Date.now();
    if (now - this.lastHeardAt >= SILENCE_LIMIT_MS) { this.close(`nothing received for ${SILENCE_LIMIT_MS / 1000}s`); return; }
    if (now - this.lastSentAt >= PING_IDLE_MS) this.send({ t: 'ping' });
  }

  private receive(data: string | Uint8Array): void {
    if (!this.open) return;
    this.lastHeardAt = Date.now();
    let frame: LinkFrame;
    try {
      if (!this.admitted && (typeof data !== 'string' || data.length > GREETING_LIMIT)) throw new Error('not a hello');
      if (typeof data !== 'string') { this.decoder.binary(data); return; }
      frame = this.decoder.text(data);
      if (typeof frame?.t !== 'string') throw new Error('no frame type');
    } catch (err) {
      this.close(`bad frame: ${message(err)}`);
      return;
    }
    switch (frame.t) {
      case 'ping': this.send({ t: 'pong' }); return;
      case 'pong': return;
      case 'note': this.handlers.note(frame.m, frame.p); return;
      case 'req': void this.answer(frame.id, frame.m, frame.p); return;
      case 'res': {
        const pending = this.pending.get(frame.id);
        if (!pending) return;
        this.pending.delete(frame.id);
        if (pending.timer) clearTimeout(pending.timer);
        if (frame.e === undefined) pending.resolve(frame.v);
        else pending.reject(new LinkRemoteError(frame.e));
        return;
      }
      default: this.handlers.frame(frame);
    }
  }

  private async answer(id: number, method: string, params: unknown): Promise<void> {
    try {
      this.send({ t: 'res', id, v: await this.handlers.request(method, params, id) });
    } catch (err) {
      this.send({ t: 'res', id, e: message(err) });
    }
  }
}
