/**
 * `QQ.create` 造出的代理:真的 fork QQ 的引擎子进程。协议端是本机的 MockOneBot,宿主带一个内存事件库;
 * 不开辅助视觉,不联网。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EventEnvelope, ToolCallContext, World } from '../../../src/core/types.ts';
import { nullLogger } from '../../../src/core/util.ts';
import type { WorldContext } from '../../../src/world.ts';
import type { QQConfigSection } from '../../../src/worlds/qq/config.ts';
import { QQ } from '../../../src/worlds/qq/definition.ts';
import { MockOneBot } from '../../helpers/mock-onebot.ts';
import { FakeHost, waitUntil } from './helpers.ts';

const GROUP = 424242;
const toolCtx: ToolCallContext = { role: 'main', log: nullLogger() };

describe('QQ 定义(引擎子进程)', () => {
  let mock: MockOneBot;
  let host: FakeHost;
  let dir: string;
  let world: World | null = null;

  beforeEach(async () => {
    mock = new MockOneBot({ port: 0, groupId: GROUP, groupName: '深夜食堂' });
    await mock.start();
    host = new FakeHost();
    dir = mkdtempSync(join(tmpdir(), 'qq-engine-'));
  });

  afterEach(async () => {
    await world?.stop();
    world = null;
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function start(): Promise<void> {
    const ctx: WorldContext<QQConfigSection> = {
      id: 'qq',
      cfg: { ...QQ.defaults(), enabled: true, wsUrl: `ws://127.0.0.1:${mock.port}`, groups: [{ id: GROUP, enabled: true }] },
      timezone: 'Asia/Shanghai',
      botName: 'bot',
      botDir: dir,
      packageDir: dir,
      dataDir: dir,
      repoRoot: dir,
      secret: () => '',
      storeSecret: () => {},
      persist: () => {},
      restart: async () => {},
    };
    world = QQ.create(ctx);
    await world.start(host);
  }

  const call = (name: string, args: Record<string, unknown>, ctx: ToolCallContext = toolCtx) =>
    world!.tools().find((tool) => tool.name === name)!.handler(args, ctx);

  it('群消息经代理落进宿主的事件库,按消息号读邻域读回的是宿主那份', async () => {
    await start();
    const mids = ['第一句', '第二句', '第三句'].map((text) => mock.emitGroupMessage({ user_id: 1001, nickname: '阿明', text }));
    await waitUntil(() => host.pushed.length === 3, '三条消息入库');
    expect(host.pushed[1].event).toMatchObject({
      type: 'qq.message',
      source: 'qq',
      senderKey: '1001',
      meta: { message_id: mids[1], conv: { kind: 'group', id: GROUP } },
    });

    expect(await call('qq_read_history', { around: `#${mids[1]}`, before: 1, after: 1 }))
      .toBe(host.pushed.map(({ event }) => event.text).join('\n'));
  });

  it('消息索引在启动时从宿主的事件库重建;起草时取走的本 World 待投事件回到这次调用', async () => {
    host.store.append({
      type: 'qq.message',
      ts: '2026-07-16T12:00:00+08:00',
      source: 'qq',
      origin: 'external',
      text: '#777 [群「深夜食堂」 12:00] 阿明(1001): 上次说到哪了',
      senderKey: '1001',
      meta: { message_id: 777, user_id: 1001, sender_name: '阿明', conv: { kind: 'group', id: GROUP } },
    });
    await start();
    const pending = (source: string, cursor: number): EventEnvelope => ({
      type: `${source}.message`,
      ts: '2026-07-16T12:01:00+08:00',
      source,
      origin: 'external',
      text: `${source} 待投`,
      cursor,
    });
    host.pendingForDrain = [pending('qq', 901), pending('console', 902)];

    const queued: EventEnvelope[] = [];
    const receipt = await call(
      'qq_draft',
      { reply_to: '#777', text: '接着说' },
      { ...toolCtx, queueExternalEvents: (events) => { queued.push(...events); } },
    );
    // 没给 to:会话是从启动前那条消息的索引里查到的。
    expect(receipt).toContain('[draft staged → 群「深夜食堂」]');
    expect(queued.map((event) => event.text)).toEqual(['qq 待投']);
    expect(host.pendingForDrain.map((event) => event.source)).toEqual(['console']);
  });

  it('带图起草与发送:句柄的字节从宿主取回,发出的这条按句柄回录', async () => {
    await start();
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const handle = host.putBlob(bytes, 'image/png');

    expect(await call('qq_draft', { to: `group:${GROUP}`, image: handle })).toContain(`[will send image: ${handle}]`);
    expect(await call('qq_confirm', { decision: 'send' })).toContain('[sent');

    const sent = mock.outbox.find((entry) => entry.action === 'send_group_msg')!;
    expect(sent.params.message).toEqual([{ type: 'image', data: { file: `base64://${Buffer.from(bytes).toString('base64')}` } }]);
    const self = host.pushed.find(({ event }) => event.type === 'qq.self')!;
    expect(self.event.blobs).toEqual([expect.objectContaining({ handle })]);
    expect(self.opts).toEqual({ deliver: false });
  });
});
