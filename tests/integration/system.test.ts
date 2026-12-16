import { messages as legacyMessages } from '../core/fixture-protocol.ts';
/** 通过临时部署与脚本化模型验证控制台 WebSocket、事件存储、工具调用和 WebUI API。 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket from 'ws';
import { assembleBot, type AssembledBot } from '../../bots/corti-soulmate/assemble.ts';
import { PERSONA_CONFIG_GROUP } from '../../bots/corti-soulmate/persona/config.ts';
import { FakeLLM, makeCfg, makeLoaded, makeTmpDir, toolReply, sleep } from '../core/helpers.ts';
import { validatePairing } from "../core/fixture-truncate.ts";
import { providerAtBoot } from '../../src/boot.ts';
import { panelStreamRoute } from '../../src/web/shared/webui-protocol.ts';
import { MockOneBot } from '../helpers/mock-onebot.ts';

async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor超时');
    await sleep(20);
  }
}

describe('全系统集成(控制台对话链路)', () => {
  const tmp = makeTmpDir();
  let bot: AssembledBot;
  let llm: FakeLLM;
  let port: number;
  let ws: WebSocket;
  const received: Array<Record<string, unknown>> = [];

  /** 端点表由同一部署根下的部署共享,activeProvider 保存在各部署配置中。 */
  const entryOnDisk = (name: string): Record<string, any> =>
    JSON.parse(readFileSync(join(tmp.dir, 'providers', name, 'config.json'), 'utf8'));

  beforeAll(async () => {

    const memoryDir = join(tmp.dir, 'persona');
    mkdirSync(join(memoryDir, 'note'), { recursive: true });
    writeFileSync(join(memoryDir, 'CONSTITUTION.md'), '# 我是谁\n测试用人格。', 'utf8');

    const cfg = makeCfg();

    cfg.providers.local = {
      kind: 'openai-responses-compat',
      baseUrl: 'http://127.0.0.1:8090/v1',
      spec: { model: 'local', thinking: false },
    };
    cfg.batching.quietGapMs = 40;
    cfg.batching.maxBatchAgeMs = 500;
    cfg.worlds.qq.enabled = false;
    cfg.worlds.console.enabled = true;
    cfg.web.port = 0;
    // WebUI 的端点接口读写部署根下的 providers/。
    for (const [name, entry] of Object.entries(cfg.providers)) {
      mkdirSync(join(tmp.dir, 'providers', name), { recursive: true });
      writeFileSync(join(tmp.dir, 'providers', name, 'config.json'), JSON.stringify(entry));
    }

    const loaded = makeLoaded({
      config: cfg,
      rootDir: tmp.dir,
      memoryDir,
      dataDir: join(tmp.dir, 'data'),
    });

    llm = new FakeLLM();
    bot = assembleBot(loaded, { llm });
    port = (await bot.start()).port as number;
  }, 15000);

  afterAll(async () => {
    try {
      ws?.close();
    } catch { /* ignore */ }
    await bot.stop();
    tmp.cleanup();
  });

  it('boot:session以system+user事件开始，assistant自然结束', async () => {
    await waitFor(() => legacyMessages(bot.core.session.records).length >= 3);
    const msgs = legacyMessages(bot.core.session.records);
    expect(msgs[0].role).toBe('system');
    expect(msgs[0].content).toContain('测试用人格');
    expect(msgs[1].role).toBe('user');
    expect(msgs[1].content).toContain('session 已开始');
    expect(msgs[2].role).toBe('assistant');
    expect(msgs[2].tool_calls).toBeUndefined();

    // 等待开场调用完成,再为下一次唤醒提供模型脚本。
    await waitFor(() => llm.calls.length >= 1);
  });

  it('WS对话:用户消息→回复→客户端收到广播', async () => {
    ws = new WebSocket(`ws://127.0.0.1:${port}${panelStreamRoute('world:console', 'chat')}`);
    ws.on('message', (data) => received.push(JSON.parse(String(data))));
    await new Promise<void>((res, rej) => {
      ws.once('open', res);
      ws.once('error', rej);
    });
    ws.send(JSON.stringify({ type: 'hello', name: 'phantivia' }));


    llm.script(
      toolReply([{ name: 'console_send', args: { text: '你好phantivia!我能看到这条消息。' } }]),
    );
    ws.send(JSON.stringify({ type: 'msg', text: '在吗,bot?' }));

    await waitFor(() =>
      received.some((m) => m.type === 'msg' && String(m.from).includes('Yukima') && String(m.text).includes('你好phantivia')),
    );
    // 等console.message确实落库(与广播之间没有顺序保证)
    await waitFor(() => bot.core.store.range({}).some((e) => e.type === 'console.message'));
    // 广播从引擎子进程先到,console_send 的回执后到:等它记进 session
    await waitFor(() => validatePairing(legacyMessages(bot.core.session.records)).length === 0);
  });

  it('事件库:console.message与console.self都落库,console.self不投递', () => {
    const events = bot.core.store.range({});
    const userMsg = events.find((e) => e.type === 'console.message');
    const selfMsg = events.find((e) => e.type === 'console.self');
    expect(userMsg).toBeTruthy();
    expect(userMsg!.text).toContain('在吗,bot?');
    expect(selfMsg).toBeTruthy();
    expect(selfMsg!.text).toContain('你好phantivia');
  });

  it('session:工具调用全部配对，回合自然结束', () => {
    const msgs = legacyMessages(bot.core.session.records);
    const issues = validatePairing(msgs);
    expect(issues).toEqual([]);
    const sendCall = msgs.find(
      (m) => m.role === 'assistant' && m.tool_calls?.some((tc) => tc.function.name === 'console_send'),
    );
    expect(sendCall).toBeTruthy();
    // Console 的内部事件进入 user 消息。

    expect(msgs.some((m) => m.role === 'user' && m.content.includes('在吗,bot?'))).toBe(true);
    expect(msgs.some((m) => m.role === 'tool' && m.content.includes('在吗,bot?'))).toBe(false);
  });

  it('WebUI API 返回状态、事件与文件内容', async () => {
    const status = (await (await fetch(`http://127.0.0.1:${port}/api/status`)).json()) as Record<string, unknown>;
    expect(status).toHaveProperty('loop');
    expect(status).toHaveProperty('chips');

    const events = (await (await fetch(`http://127.0.0.1:${port}/api/events`)).json()) as {
      events: unknown[];
    };
    expect(events.events.length).toBeGreaterThanOrEqual(2);

    const file = await fetch(`http://127.0.0.1:${port}/api/webui/providers/memory%3Acorti-soulmate/panels/workspace/read`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ args: ['CONSTITUTION.md'] }),
    });
    expect(file.status).toBe(200);
  });

  it('记忆工具写笔记:真实落盘到 persona/', async () => {
    llm.script(
      toolReply([
        { name: 'write_file', args: { path: 'note/第一次对话.md', content: '今天phantivia来打了招呼。' } },
      ]),
    );
    ws.send(JSON.stringify({ type: 'msg', text: '记住今天哦' }));
    await waitFor(() => existsSync(join(tmp.dir, 'persona', 'note', '第一次对话.md')));
  });

  it('端点接口保存模型配置', async () => {
    const originalLocal = entryOnDisk('local');
    const setModel = async (spec: Record<string, unknown>) => {
      const detail = await (await fetch(`http://127.0.0.1:${port}/api/providers/fixture`)).json() as { entry: Record<string, unknown>; revision: string };
      return fetch(`http://127.0.0.1:${port}/api/providers/fixture/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'fixture', entry: { ...detail.entry, spec, pricing: [] }, expectedRevision: detail.revision }),
      });
    };

    let r = await setModel({ model: 'test-reasoner', thinking: false });
    expect(r.status).toBe(200);

    expect(bot.core.activeSpec()).toEqual({ model: 'test-reasoner', thinking: false });
    expect(entryOnDisk('fixture').spec).toEqual({ model: 'test-reasoner', thinking: false });

    r = await setModel({ model: 'test-reasoner', thinking: true, reasoningEffort: 'high' });
    expect(r.status).toBe(200);
    const onDisk = entryOnDisk('fixture');
    expect(onDisk.spec).toEqual({ model: 'test-reasoner', thinking: true, reasoningEffort: 'high' });

    expect(onDisk.profiles).toBeUndefined();

    expect(entryOnDisk('local')).toEqual(originalLocal);
  });

  it('配置项热改:声明驱动的路径读写,数组/nullable/热生效,落盘只动被改的路径', async () => {
    type Groups = { groups: Array<{ group: { id: string; owner: string; schema: { properties: Record<string, unknown> } }; values: Record<string, unknown> }> };
    const cget = async () => (await (await fetch(`http://127.0.0.1:${port}/api/config`)).json()) as Groups;
    const cpost = (body: Record<string, unknown>) => fetch(`http://127.0.0.1:${port}/api/config`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const pcOf = async () => (await cget()).groups.find((x) => x.group.id === PERSONA_CONFIG_GROUP.id)!;

    const g = await cget();
    // 未激活 World 的配置仍可编辑。
    const endpointGroups = Object.entries(bot.core.config.providers).flatMap(([name, entry]) => [
      { id: `llm.${entry.kind}.${name}.connection`, owner: `provider:${entry.kind}` },
      { id: `llm.${entry.kind}.${name}.protocol`, owner: `provider:${entry.kind}` },
    ]);

    expect(g.groups.map((x) => x.group.id)).toEqual([
      'core', PERSONA_CONFIG_GROUP.id,
      'world:console', 'world:qq', 'world:bilibili',
      'world:minecraft', 'world:minecraft:rhythm', 'world:minecraft:client', 'world:minecraft:player',
      'world:websearch',
      ...endpointGroups.map(group => group.id),
    ]);
    // id 标识具体实例；owner 标识与实例无关的架构角色。
    expect(g.groups.map((x) => x.group.owner)).toEqual([
      'core', 'persona',
      'world:console', 'world:qq', 'world:bilibili',
      'world:minecraft', 'world:minecraft', 'world:minecraft', 'world:minecraft',
      'world:websearch',
      ...endpointGroups.map(group => group.owner),
    ]);
    const pc0 = g.groups.find((x) => x.group.id === PERSONA_CONFIG_GROUP.id)!;
    expect(pc0.group.schema.properties['context.maxTokens']).toBeTruthy();
    expect(pc0.values['context.maxTokens']).toBe(bot.core.config.context.maxTokens);

    let r = await cpost({
      group: PERSONA_CONFIG_GROUP.id,
      values: {
        'context.maxTokens': 100000,
        'tick.dayIntervalMinutes': [45, 90],
        'tick.nightIntervalMinutes': null, // null 禁用夜间 tick 调度。
        'memo.residentCap': 9,
      },
    });
    expect(r.status).toBe(200);
    expect(bot.core.config.context.maxTokens).toBe(100000);
    expect(bot.core.config.tick.dayIntervalMinutes).toEqual([45, 90]);
    expect(bot.core.config.tick.nightIntervalMinutes).toBeNull();
    expect(bot.core.config.memo.residentCap).toBe(9);
    expect((await pcOf()).values['tick.nightIntervalMinutes']).toBeNull();
    let onDisk = JSON.parse(readFileSync(join(tmp.dir, 'config.json'), 'utf8'));

    expect(onDisk.context.maxTokens).toBe(100000);
    expect(entryOnDisk('fixture').spec).toBeTruthy();

    r = await cpost({ group: PERSONA_CONFIG_GROUP.id, values: { 'context.maxTokens': 111000 } });
    expect(r.status).toBe(200);
    onDisk = JSON.parse(readFileSync(join(tmp.dir, 'config.json'), 'utf8'));
    expect(onDisk.context.maxTokens).toBe(111000);
    expect(entryOnDisk('fixture').spec.model).toBe('test-reasoner');

    r = await cpost({ group: PERSONA_CONFIG_GROUP.id, values: { 'context.maxTokens': 100 /* < min 8000 */ } });
    expect(r.status).toBe(400);
    expect(bot.core.config.context.maxTokens).toBe(111000);

    // 每个配置组只接受自身 schema 声明的键。
    const hn = (await cget()).groups.find((x) => x.group.id === 'core')!;
    expect(hn.group.schema.properties['context.maxTokens']).toBeUndefined();
    r = await cpost({ group: 'core', values: { 'context.maxTokens': 8000 } });
    expect(r.status).toBe(400);
    expect(bot.core.config.context.maxTokens).toBe(111000);
  });

  it('一键清空:全部部分清除,session最后重开,循环仍活着', async () => {
    const r = await fetch(`http://127.0.0.1:${port}/api/storage/clear-all`, { method: 'POST' });
    const out = (await r.json()) as { ok: boolean; results: Array<{ key: string; ok: boolean }> };
    expect(r.status).toBe(200);
    expect(out.ok).toBe(true);
    expect(out.results[out.results.length - 1].key).toBe('session');
    expect(out.results.map((x) => x.key)).toContain('media');
    // Clear-all 会用内部事件重开会话；外部事件库保持为空。
    expect(bot.core.store.range({ origin: 'external' })).toHaveLength(0);
    await waitFor(() => legacyMessages(bot.core.session.records).some(
      (m) => m.role === 'user' && m.content.includes('session 已开始'),
    ));
    ws.send(JSON.stringify({ type: 'msg', text: '还在吗?' }));
    await waitFor(() => bot.core.store.range({}).some((e) => e.text.includes('还在吗?')));
  });
});

it.each(['empty', 'unselected', 'modelless'] as const)('WebUI 在供应商 %s 状态下可启动', async (state) => {
  const tmp = makeTmpDir();
  const cfg = makeCfg();
  cfg.providers = state === 'empty' ? {} : {
    endpoint: { kind: 'openai-responses-compat', baseUrl: 'https://example.invalid' },
  };
  cfg.activeProvider = state === 'modelless' ? 'endpoint' : '';
  cfg.web.port = 0;
  // QQ World 渲染图片段时查询主模型是否接收图像。
  const onebot = new MockOneBot({ port: 0, groupId: 424242, groupName: '测试群' });
  cfg.worlds.qq.enabled = true;
  cfg.worlds.qq.wsUrl = `ws://127.0.0.1:${await onebot.start()}`;
  const memoryDir = join(tmp.dir, 'memory');
  mkdirSync(memoryDir, { recursive: true });
  const bot = assembleBot(makeLoaded({ config: cfg, rootDir: tmp.dir, memoryDir, dataDir: join(tmp.dir, 'data') }), { llm: new FakeLLM() });
  bot.core.bus.setPaused(true);
  try {
    expect(providerAtBoot(cfg)?.spec?.model).toBeUndefined();
    const { port } = await bot.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/providers`);
    expect(response.status).toBe(200);
    const hub = await response.json() as { active: string; providers: Array<{ name: string }> };
    expect(hub.active).toBe(cfg.activeProvider);
    expect(hub.providers.map(entry => entry.name)).toEqual(Object.keys(cfg.providers));
  } finally {
    await bot.stop();
    await onebot.close();
    tmp.cleanup();
  }
}, 15000);
