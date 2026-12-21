/**
 * 引擎子进程里的 World 经代理接到真的 Core 上:事件落真的事件库,候选经真的主循环投递。
 * World 是 fixtures 里的 probe,真的 fork 子进程。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { Core } from '../core/fixture-core.ts';
import { FakeLLM, makeCfg, makeFakePersona, makeLoaded, makeTmpDir, sleep } from '../core/helpers.ts';
import type { ToolCallContext } from '../../src/core/types.ts';
import { nullLogger } from '../../src/core/util.ts';
import type { WorldContext } from '../../src/world.ts';
import { ContextEngineProxy } from '../../src/world-engine/context-proxy.ts';
import { createProbeWorld, PROBE_MIME, PROBE_SECRET, type ProbeSection } from '../fixtures/world-engine/probe-world.ts';

const ENTRY = fileURLToPath(new URL('../fixtures/world-engine/probe-child.ts', import.meta.url));
const toolCtx: ToolCallContext = { role: 'main', log: nullLogger() };

function probeProxy(): ContextEngineProxy<ProbeSection> {
  const ctx: WorldContext<ProbeSection> = {
    id: 'probe',
    cfg: { enabled: true, greeting: 'hi', count: 1 },
    timezone: 'Asia/Shanghai',
    botName: 'bot',
    botDir: '.',
    packageDir: '.',
    dataDir: '.',
    repoRoot: '.',
    secret: () => 'k',
    storeSecret: () => {},
    persist: () => {},
    restart: async () => {},
  };
  return new ContextEngineProxy({
    ctx, create: createProbeWorld, entry: ENTRY, label: 'Probe', secretNames: [PROBE_SECRET], acceptsMimes: [PROBE_MIME],
  });
}

describe('EngineProxy 接在 Core 上', () => {
  let tmp: ReturnType<typeof makeTmpDir> | null = null;
  afterEach(() => {
    tmp?.cleanup();
    tmp = null;
  });

  async function running() {
    tmp = makeTmpDir();
    const config = makeCfg();
    config.worlds.qq.enabled = false;
    const loaded = makeLoaded({ config, rootDir: tmp.dir, memoryDir: `${tmp.dir}/persona`, dataDir: `${tmp.dir}/data` });
    const proxy = probeProxy();
    const persona = makeFakePersona([], { cfg: loaded.config, worlds: [proxy], silent: true });
    const core = new Core(loaded, { persona, worlds: [proxy], llm: new FakeLLM() });
    await core.start();
    const call = (name: string) => proxy.tools().find((t) => t.name === name)!.handler({}, toolCtx);
    return { core, call };
  }

  it('子进程推的事件带附件落库;事件库和附件经异步成员读回', async () => {
    const { core, call } = await running();
    try {
      expect(await call('probe_blob_event')).toBe(`1,2,3:${PROBE_MIME}:true:true`);
      const [event] = core.store.range({ source: 'probe' });
      expect(core.resolveBlob(event.blobs![0].handle)?.bytes).toEqual(Buffer.from([1, 2, 3]));
    } finally {
      await core.stop();
    }
  });

  it('候选在投递时由子进程里的投影函数生成正文', async () => {
    const { core, call } = await running();
    try {
      expect(await call('probe_candidate')).toBe('pushed');
      let receipt = core.session.messages.find((m) => m.content.includes('[picked:started:7]'));
      for (let i = 0; i < 150 && !receipt; i++) {
        await sleep(20);
        receipt = core.session.messages.find((m) => m.content.includes('[picked:started:7]'));
      }
      expect(receipt).toBeDefined();
    } finally {
      await core.stop();
    }
  });
});
