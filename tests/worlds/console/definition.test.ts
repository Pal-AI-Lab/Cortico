/** `CONSOLE.create` 造出的代理:真的 fork 控制台 World 的引擎子进程,对话连接经它收发。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorldStreamSocket } from '../../../src/core/types.ts';
import type { WorldContext } from '../../../src/world.ts';
import { CONSOLE } from '../../../src/worlds/console/definition.ts';
import { CONSOLE_DEFAULTS, type ConsoleConfigSection } from '../../../src/worlds/console/config.ts';
import type { ConsoleWorldProxy } from '../../../src/worlds/console/proxy.ts';
import { text } from '../../../src/worlds/console/strings.ts';
import { FakeHost } from '../../web/fakes.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
/** 状态每秒上报一次,连接和帧各隔一次 IPC 往返。 */
const ARRIVES = { timeout: 5000 };

function create(): ConsoleWorldProxy {
  const ctx: WorldContext<ConsoleConfigSection> = {
    id: 'console',
    cfg: { ...CONSOLE_DEFAULTS, enabled: true },
    timezone: 'Asia/Shanghai',
    botName: 'bot',
    botDir: '.',
    packageDir: '.',
    dataDir: '.',
    repoRoot: '.',
    secret: () => '',
    storeSecret: () => {},
    persist: () => {},
    restart: async () => {},
  };
  // 挂载表里取出来的就是这个类,bot 按它读在线人数。
  return CONSOLE.create(ctx) as ConsoleWorldProxy;
}

/** 对话连接在 WebUI 服务端的这一头:记下收到的帧,能替浏览器发帧。 */
function fakeSocket() {
  const sent: string[] = [];
  const onMessage: Array<(text: string) => void> = [];
  const onClose: Array<() => void> = [];
  let open = true;
  const socket: WorldStreamSocket = {
    send: (data) => { if (open) sent.push(data); },
    close: () => {
      if (!open) return;
      open = false;
      for (const cb of onClose) cb();
    },
    onMessage: (cb) => { onMessage.push(cb); },
    onClose: (cb) => { onClose.push(cb); },
    get open() {
      return open;
    },
  };
  return {
    socket,
    frames: () => sent.map((s) => JSON.parse(s) as Record<string, unknown>),
    say: (frame: unknown) => { for (const cb of onMessage) cb(JSON.stringify(frame)); },
  };
}

describe('CONSOLE 定义(引擎子进程)', () => {
  let stop: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await stop?.();
    stop = null;
  });

  async function started(host: FakeHost): Promise<ConsoleWorldProxy> {
    const world = create();
    await world.start(host);
    stop = () => world.stop();
    return world;
  }

  it('一轮对话经子进程:历史回放读主进程的事件库,带图消息落库后回显句柄,提示按连接的界面语言', async () => {
    const host = new FakeHost();
    host.store.append({
      type: 'console.message', ts: '2026-08-12T10:00:00+08:00', source: 'console', origin: 'internal',
      text: '[10:00] 阿明: 昨天那事', senderKey: '阿明', meta: { from: '阿明', body: '昨天那事' },
    });
    const world = await started(host);
    const t = text('en');

    const peer = fakeSocket();
    world.webUi('en').stream!('chat', peer.socket);
    peer.say({ type: 'hello', name: '阿明' });
    peer.say({ type: 'msg', text: '看看这个', images: [{ mime: 'image/png', base64: PNG.toString('base64') }] });
    await vi.waitFor(() => expect(peer.frames().some((f) => f.type === 'msg' && !f.history)).toBe(true), ARRIVES);

    const frames = peer.frames();
    expect(frames.slice(0, 3)).toEqual([
      { type: 'sys', text: t.greeting },
      { type: 'sys', text: t.hello('阿明') },
      { type: 'msg', from: '阿明', text: '昨天那事', ts: '2026-08-12T10:00:00+08:00', history: true },
    ]);
    // 宿主的模型不接受图像:这一问和模型名都读自主进程推来的模型事实。
    expect(frames).toContainEqual({ type: 'sys', kind: 'warning', text: t.modelBlind(host.modelFacts.model()) });

    const stored = host.pushed.find((p) => p.e.type === 'console.message')!;
    const handle = stored.e.blobs![0].handle;
    expect(Buffer.from(host.blob(handle)!.bytes).equals(PNG)).toBe(true);
    expect(stored.opts?.trigger).toBe('flush');
    expect(frames.at(-1)).toMatchObject({ type: 'msg', from: '阿明', text: '看看这个', images: [{ ref: handle, mime: 'image/png' }] });
  });

  it('在线人数经子进程上报的状态到达代理的 onlineCount()', async () => {
    const world = await started(new FakeHost());
    const peer = fakeSocket();
    world.webUi().stream!('chat', peer.socket);
    await vi.waitFor(() => expect(world.onlineCount()).toBe(1), ARRIVES);
    peer.socket.close();
    await vi.waitFor(() => expect(world.onlineCount()).toBe(0), ARRIVES);
  });

  it('启动前的连接接在主进程实例上并计入在线人数,启动时被关掉', async () => {
    const world = create();
    const early = fakeSocket();
    world.webUi().stream!('chat', early.socket);
    expect(early.frames()).toEqual([{ type: 'sys', text: text('zh').greeting }]);
    expect(world.onlineCount()).toBe(1);

    await world.start(new FakeHost());
    stop = () => world.stop();
    expect(early.socket.open).toBe(false);
    expect(world.onlineCount()).toBe(0);
  });
});
