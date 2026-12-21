/** `BILIBILI.create` 造出的代理:真的 fork B 站直播间的引擎子进程。没配房间号,不联网;Overlay 关着,不占它的固定端口。 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolCallContext } from '../../../src/core/types.ts';
import { nullLogger } from '../../../src/core/util.ts';
import type { WorldContext } from '../../../src/world.ts';
import { BILIBILI } from '../../../src/worlds/bilibili/definition.ts';
import { BILIBILI_DEFAULTS, type BilibiliConfigSection } from '../../../src/worlds/bilibili/config.ts';
import { FakeHost } from '../../helpers/fake-host.ts';

const toolCtx: ToolCallContext = { role: 'main', log: nullLogger() };

describe('BILIBILI 定义(引擎子进程)', () => {
  let dir: string | null = null;
  let stop: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await stop?.();
    stop = null;
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  const contextIn = (root: string): WorldContext<BilibiliConfigSection> => ({
    id: 'bilibili',
    cfg: { ...structuredClone(BILIBILI_DEFAULTS), overlay: { ...structuredClone(BILIBILI_DEFAULTS.overlay), enabled: false } },
    timezone: 'Asia/Shanghai',
    botName: 'bot',
    botDir: root,
    packageDir: root,
    dataDir: root,
    repoRoot: root,
    secret: () => '',
    storeSecret: () => {},
    persist: () => {},
    restart: async () => {},
  });

  it('公告由子进程里的实例写下,环境提示词变量读到的是它那份', async () => {
    dir = mkdtempSync(join(tmpdir(), 'bilibili-engine-'));
    const world = BILIBILI.create(contextIn(dir));
    await world.start(new FakeHost());
    stop = () => world.stop();

    const announce = world.tools().find((t) => t.name === 'bilibili_set_announcement')!;
    expect(await announce.handler({ text: '今晚八点开播' }, toolCtx)).toContain('今晚八点开播');
    const vars = await world.envPromptVars();
    expect(vars?.['bilibili.agentAnnouncement']).toBe('今晚八点开播');
  });

  it('主进程刚改的配置,紧接着读环境提示词变量就读到', async () => {
    dir = mkdtempSync(join(tmpdir(), 'bilibili-engine-'));
    const ctx = contextIn(dir);
    const world = BILIBILI.create(ctx);
    await world.start(new FakeHost());
    stop = () => world.stop();

    ctx.cfg.overlay.agentNoticeMaxChars = BILIBILI_DEFAULTS.overlay.agentNoticeMaxChars + 7;
    const vars = await world.envPromptVars();
    expect(vars?.['bilibili.agentAnnouncementLimit']).toBe(String(BILIBILI_DEFAULTS.overlay.agentNoticeMaxChars + 7));
  });
});
