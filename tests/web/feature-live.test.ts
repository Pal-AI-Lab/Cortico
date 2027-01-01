/**
 * 控制台页使用变量形式的动态 import，避免根 tsconfig 将 DOM 代码拉入 Node 检查；浏览器类型由 tsconfig.web.json 检查。
 * 迷你 DOM 实现 addEventListener 的 signal 选项，保证卸载后的监听计数有效。
 * WebSocket 及其退避定时器、fetch 和 fork 轮询时钟均可控。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { responseTimelineFixture } from './response-timeline-fixture.ts';
import { records } from '../core/fixture-protocol.ts';
import {record,message,functionCall,functionResult}from'../../src/protocol/open-responses/context.ts';
import {estimateMessagesTokens}from'../../src/protocol/open-responses/tokens.ts';
import { extendMiniElement, miniWindow } from './mini-dom.ts';

// 控制台的输入器直接取自 prompt-input(为了草稿保留),这里改道到每个用例装的桩上。
vi.mock('../../src/web/client/ui/prompt-input.tsx', () => ({
  promptInput: (_doc: unknown, _signal: unknown, opts: unknown) => (globalThis as { __promptInput?: (o: unknown) => unknown }).__promptInput!(opts),
}));

const UI_ENTRY = '../../src/web/client/ui/index.ts';
const LIFECYCLE_ENTRY = '../../src/web/client/core/lifecycle.ts';
const ROUTER_ENTRY = '../../src/web/client/core/router.ts';
const LIVE_ENTRY = '../../src/web/client/features/live/index.ts';
const CONTEXT_ENTRY = '../../src/web/client/features/live/context.ts';
const DIAG_ENTRY = '../../src/web/client/features/live/diagnostics.ts';
const FEATURE_ENTRY = '../../src/web/client/features/feature.ts';

type Any = any;

const { createWebUi } = (await import(UI_ENTRY)) as Any;
const { Lifecycle } = (await import(LIFECYCLE_ENTRY)) as Any;
const { Router, parseHash } = (await import(ROUTER_ENTRY)) as Any;
const live = (await import(LIVE_ENTRY)) as Any;
const cx = (await import(CONTEXT_ENTRY)) as Any;
const diag = (await import(DIAG_ENTRY)) as Any;
const { featureAvailable } = (await import(FEATURE_ENTRY)) as Any;

// ---------------------------------------------------------------------------
// 迷你 DOM 桩
// ---------------------------------------------------------------------------

type Listener = (ev: Any) => void;
interface ListenOptions {
  signal?: AbortSignal;
  once?: boolean;
}

class Listeners {
  private map = new Map<string, Listener[]>();
  add(type: string, fn: Listener, opts?: ListenOptions): void {
    if (opts?.signal?.aborted) return;
    const wrapped: Listener = opts?.once
      ? (ev) => {
          this.remove(type, wrapped);
          fn(ev);
        }
      : fn;
    const arr = this.map.get(type) ?? [];
    arr.push(wrapped);
    this.map.set(type, arr);
    opts?.signal?.addEventListener('abort', () => this.remove(type, wrapped), { once: true });
  }
  remove(type: string, fn: Listener): void {
    const arr = this.map.get(type) ?? [];
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
    this.map.set(type, arr);
  }
  fire(type: string, ev: Any): void {
    for (const fn of (this.map.get(type) ?? []).slice()) fn(ev);
  }
  count(type: string): number {
    return (this.map.get(type) ?? []).length;
  }
  total(): number {
    let n = 0;
    for (const arr of this.map.values()) n += arr.length;
    return n;
  }
}

class FakeEl {
  readonly tagName: string;
  readonly ownerDocument: FakeDoc;
  readonly nodeType = 1;
  className = '';
  type = '';
  open = false;
  value = '';
  checked = false;
  rows = 0;
  colSpan = 1;
  disabled = false;
  placeholder = '';
  title = '';
  href = '';
  download = '';
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  attrs = new Map<string, string>();
  listeners = new Listeners();
  ownText = '';
  scrollTop = 0;
  scrolledIntoView = false;
  scrollHeight = 0;
  clientHeight = 0;
  constructor(tag: string, doc: FakeDoc) {
    this.tagName = tag;
    this.ownerDocument = doc;
  }
  get textContent(): string {
    return this.ownText + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.children = [];
    this.ownText = v;
  }
  appendChild(node: FakeEl): FakeEl {
    node.parent?.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = this;
    this.children.push(node);
    return node;
  }
  append(...nodes: FakeEl[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  replaceChildren(...nodes: FakeEl[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.ownText = '';
    this.append(...nodes);
  }
  scrollIntoView(): void { this.scrolledIntoView = true; }
  insertBefore(node: FakeEl, ref: FakeEl | null): FakeEl {
    node.parent?.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i >= 0) this.children.splice(i, 0, node);
    else this.children.push(node);
    return node;
  }
  replaceWith(node: FakeEl): void {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    node.parent?.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = this.parent;
    this.parent.children.splice(i, 1, node);
    this.parent = null;
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  focus(): void {}
  select(): void {}
  click(): void {}
  addEventListener(type: string, fn: Listener, opts?: ListenOptions): void {
    this.listeners.add(type, fn, opts);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.remove(type, fn);
  }
  dispatchEvent(ev: Any): void {
    if (ev.target === undefined) ev.target = this;
    let node: FakeEl | null = this;
    while (node) {
      node.listeners.fire(ev.type, ev);
      node = node.parent;
    }
  }
  countListeners(type: string): number {
    return this.listeners.count(type);
  }
  /** 整棵子树上还挂着多少监听(测试自用) */
  totalListeners(): number {
    return this.children.reduce((n, c) => n + c.totalListeners(), this.listeners.total());
  }
  /** 递归找第一个 class 含某个词的后代 */
  find(cls: string): FakeEl | null {
    for (const c of this.children) {
      if (c.className.split(' ').includes(cls)) return c;
      const hit = c.find(cls);
      if (hit) return hit;
    }
    return null;
  }
  /** 递归找所有 class 含某个词的后代 */
  findAll(cls: string, out: FakeEl[] = []): FakeEl[] {
    for (const c of this.children) {
      if (c.className.split(' ').includes(cls)) out.push(c);
      c.findAll(cls, out);
    }
    return out;
  }
}

extendMiniElement(FakeEl);

class FakeDoc {
  listeners = new Listeners();
  body: FakeEl;
  title = '';
  defaultView: Any = miniWindow();
  constructor() {
    this.body = new FakeEl('body', this);
  }
  /** 建过的元素;下载那条链把 a 建出来又马上摘掉,断言只能从这里看。 */
  created: FakeEl[] = [];
  createElement(tag: string): FakeEl {
    const el = new FakeEl(tag, this);
    this.created.push(el);
    return el;
  }
  /** 标识用的内联 SVG 走这条；命名空间在这套桩里不影响任何断言。 */
  createElementNS(_ns: string, tag: string): FakeEl {
    return new FakeEl(tag, this);
  }
  addEventListener(type: string, fn: Listener, opts?: ListenOptions): void {
    this.listeners.add(type, fn, opts);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.remove(type, fn);
  }
  countListeners(type: string): number {
    return this.listeners.count(type);
  }
}

// ---------------------------------------------------------------------------
// 假 WebSocket 环境
// ---------------------------------------------------------------------------

class FakeSocket {
  private messageOffsets: number[] = [];
  private itemCount = 0;
  readyState = 0;
  closed = false;
  onopen: Any = null;
  onclose: Any = null;
  onerror: Any = null;
  onmessage: Any = null;
  constructor(readonly url: string) {}
  send(_raw?: string): void {}
  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({});
  }
  /** 连上 */
  up(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  /** 推一帧 */
  emit(frame: unknown): void {
    const input = frame as Any;
    const encoded = { ...input };
    for (const field of ['session', 'messages', 'head']) {
      if (!Array.isArray(input[field])) continue;
      encoded[field] = records(input[field]);
      if (field !== 'head') {
        this.messageOffsets = []; this.itemCount = 0;
        for (const entry of input[field]) { this.messageOffsets.push(this.itemCount); this.itemCount += records([entry]).length; }
      }
    }
    if (input.t === 'session.append') {
      const index = this.messageOffsets[input.index] ?? this.itemCount + input.index - this.messageOffsets.length;
      const items = records([input.message]);
      if (input.index === this.messageOffsets.length) { this.messageOffsets.push(this.itemCount); this.itemCount += items.length; }
      items.forEach((message, offset) => this.onmessage?.({ data: JSON.stringify({ ...encoded, index: index + offset, message }) }));
    } else this.onmessage?.({ data: JSON.stringify(encoded) });
  }
  /** 推一段坏文本 */
  emitRaw(text: string): void {
    this.onmessage?.({ data: text });
  }
}

function fakeEnv() {
  const sockets: FakeSocket[] = [];
  const timers = new Map<number, () => void>();
  let seq = 0;
  return {
    sockets,
    timers,
    env: {
      wsUrl: (p: string) => `ws://test${p}`,
      createSocket: (url: string) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      setTimer: (fn: () => void) => {
        seq += 1;
        timers.set(seq, fn);
        return seq;
      },
      clearTimer: (id: number) => {
        timers.delete(id);
      },
    },
  };
}

// ---------------------------------------------------------------------------
// 假 fetch / 假 FeatureContext
// ---------------------------------------------------------------------------

const fetched: string[] = [];
/** 每次挂载把输入器的提交回调记在这里,用例直接按它模拟操作员发话。 */
const submitted: Array<(text: string, images: unknown[]) => boolean> = [];

function stubFetch(reply: (url: string) => unknown): void {
  vi.stubGlobal('fetch', (url: unknown) => {
    fetched.push(String(url));
    const raw = reply(String(url)) as Any;
    const body = raw?.messages ? { ...raw, messages: records(raw.messages) } : raw;
    return Promise.resolve(
      new Response(JSON.stringify(body ?? {}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
}

function fakeWin(hash = '#/live'): Any {
  const listeners = new Listeners();
  return {
    location: { hash },
    addEventListener: (t: string, fn: Listener) => listeners.add(t, fn),
    removeEventListener: (t: string, fn: Listener) => listeners.remove(t, fn),
  };
}

interface Ctx {
  ctx: Any;
  doc: FakeDoc;
  root: FakeEl;
  lifecycle: Any;
  errors: unknown[];
}

function mkCtx(capabilities: Record<string, boolean>, hash = '#/live'): Ctx {
  const doc = new FakeDoc();
  const root = doc.createElement('div');
  doc.body.appendChild(root);
  const errors: unknown[] = [];
  const lifecycle = new Lifecycle((e: unknown) => errors.push(e));
  const store: Record<string, unknown> = {};
  const memo = {
    get: <T,>(k: string, d: T): T => (k in store ? (store[k] as T) : d),
    set: (k: string, v: unknown): void => {
      store[k] = v;
    },
  };
  const ui = createWebUi({ memo, overlayHost: doc.body, doc, signal: lifecycle.signal });
  ui.promptInput = (globalThis as Any).__promptInput = (opts: Any): Any => {
    const el = ui.h('div', 'prompt-input-host');
    el.appendChild(ui.h('textarea', 'prompt-textarea'));
    if (opts.leading) el.appendChild(opts.leading);
    if (opts.tools) el.appendChild(opts.tools);
    submitted.push(opts.onSubmit);
    return {
      el,
      focus: (): void => {},
      setDisabled: (): void => {},
      setPlaceholder: (): void => {},
    };
  };
  const router = new Router({ win: fakeWin(hash), confirmLeave: async () => true });
  const ctx = {
    root,
    lifecycle,
    signal: lifecycle.signal,
    ui,
    router,
    route: parseHash(hash),
    capabilities,
    onError: (e: unknown) => errors.push(e),
  };
  return { ctx, doc, root, lifecycle, errors };
}

/**
 * 让挂起的 promise 链跑完。
 *
 * 用 `setImmediate` 而不是数几个微任务:`Response.text()` 那条链在 undici 里要过
 * 一趟宏任务,数微任务数不到头。所以下面的假时钟**故意不接管 `setImmediate`**——
 * 它是这里唯一还需要真的跑起来的那一档。
 */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};

beforeEach(() => {
  fetched.length = 0;
  submitted.length = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ===========================================================================
// 纯函数
// ===========================================================================

describe('上下文占用 · 纯计算', () => {
  it('estTok:中日韩按 0.6、其余按 0.3,向上取整', () => {
    expect(cx.estTok('')).toBe(0);
    expect(cx.estTok(null)).toBe(0);
    expect(cx.estTok('你好')).toBe(2); // ceil(1.2)
    expect(cx.estTok('abc')).toBe(1); // ceil(0.9)
    expect(cx.estTok('你好abc')).toBe(3); // ceil(1.2+0.9)
  });

  it('jsonTok:空值给 0,其余按序列化后的字数算', () => {
    expect(cx.jsonTok(null)).toBe(0);
    expect(cx.jsonTok(undefined)).toBe(0);
    expect(cx.jsonTok({ a: 1 })).toBe(cx.estTok('{"a":1}'));
  });

  it('parsePrefixSegments:按 ━━━ 段名 ━━━ 切开,前言归 (前言)', () => {
    const seg = cx.parsePrefixSegments('开场白\n━━━ ORIENTATION ━━━\nhello\n━━━ 记忆 ━━━\nmemo');
    expect(Object.keys(seg)).toEqual(['(前言)', 'ORIENTATION', '记忆']);
    expect(seg['(前言)']).toBe('开场白');
    expect(seg['ORIENTATION']).toBe('hello');
    expect(seg['记忆']).toBe('memo');
    expect(cx.parsePrefixSegments('')).toEqual({});
  });

  it('computeCtx:空 session 给 null;分类之和等于总量', () => {
    expect(cx.computeCtx({ messages: [], toolSchemas: [], status: null })).toBe(null);
    const sys = '━━━ ORIENTATION ━━━\nhello\n━━━ 记忆 ━━━\nmemo';
    const d = cx.computeCtx({
      messages: records([
        { role: 'system', content: sys },
        { role: 'assistant', content: 'hi', reasoning_content: '想想' },
        { role: 'tool', content: '回执', tool_call_id: 'c1' },
      ]),
      toolSchemas: [{ name: 'look', description: 'look', parameters: { type: 'object' } }],
      status: { loop: { context: { maxTokens: 1000, softRatio: 0.5 } } },
    });
    const by = (k: string): number => d.cats.find((c: Any) => c.key === k).tok;
    expect(by('orient')).toBe(cx.estTok('hello'));
    expect(by('memory')).toBe(cx.estTok('memo'));
    expect(by('reasoning')).toBe(cx.estTok('想想') + 8);
    expect(by('toolsSchema')).toBeGreaterThan(0);
    expect(by('toolIO')).toBe(cx.estTok('回执') + 8);
    expect(d.total).toBe(d.cats.reduce((s: number, c: Any) => s + c.tok, 0));
    expect(d.maxTokens).toBe(1000);
    expect(d.softTokens).toBe(500);
    expect(d.toolCount).toBe(1);
  });

  it('computeCtx:圈的分母取 Persona 阶段预算与模型输入上限中较小的一个', () => {
    const messages = records([{ role: 'system', content: 'sys' }]);
    const tighter = cx.computeCtx({ messages, toolSchemas: [], status: { loop: { context: { hardTokens: 800 } }, context: { maxTokens: 1000, softRatio: 0.5 } } });
    expect(tighter.maxTokens).toBe(800);
    expect(tighter.softTokens).toBe(500);
    const looser = cx.computeCtx({ messages, toolSchemas: [], status: { loop: { context: { hardTokens: 4000 } }, context: { maxTokens: 1000 } } });
    expect(looser.maxTokens).toBe(1000);
  });

  it('标准 Item 的分类使用运行时估算，包含加密推理并完整移除历史 reasoning Item',async()=>{
    const entries=[message('system','prefix'),record({type:'reasoning',id:'r',summary:[],encrypted_content:'opaque'.repeat(100),content:[{type:'reasoning_text',text:'think'}]}),functionCall('c','inspect','{}'),functionResult('c','done')];
    const input={messages:entries,toolSchemas:[],status:{context:{keepPastThinking:true}}};
    expect(cx.computeCtx(input).total).toBe(estimateMessagesTokens(entries));
    input.status.context.keepPastThinking=false;
    expect(cx.computeCtx(input).total).toBe(estimateMessagesTokens(entries.filter(entry=>entry.item.type!=='reasoning')));
    expect(cx.computeCtx(input).strippedThinking).toBe(estimateMessagesTokens([entries[1]]));
  });

  it('computeCtx:丢弃历史思维链时按丢弃后算,并报出省下的量', () => {
    const messages = records([
      { role: 'system', content: 'sys' },
      { role: 'assistant', content: '', reasoning_content: '很长的一段思考' },
      { role: 'assistant', content: '', reasoning_content: '最近这轮' },
    ]);
    const dropped = cx.computeCtx({
      messages,
      toolSchemas: [],
      status: { context: { keepPastThinking: false } },
    });
    expect(dropped.cats.find((c: Any) => c.key === 'reasoning').tok).toBe(0);
    expect(dropped.keepOn).toBe(false);
    expect(dropped.strippedThinking).toBe(estimateMessagesTokens(messages.filter(entry => entry.item.type === 'reasoning')));

    // 保留是缺省:占用里照常计思维链,省下的量为 0
    const kept = cx.computeCtx({ messages, toolSchemas: [], status: { context: {} } });
    expect(kept.cats.find((c: Any) => c.key === 'reasoning').tok).toBe(
      estimateMessagesTokens(messages.filter(entry => entry.item.type === 'reasoning')),
    );
    expect(kept.keepOn).toBe(true);
    expect(kept.strippedThinking).toBe(0);
  });

  it('fork 继承的合成开头保留推理，空系统 Item 的结构开销仍计入上下文', () => {
    const reasoning = responseTimelineFixture().entries[4];
    const synthetic = { ...reasoning, context: { ...reasoning.context, head: true as const } };
    const session = [message('system', ''), synthetic, reasoning];
    const result = cx.computeCtx({ messages: session, toolSchemas: [], status: { context: { keepPastThinking: false } } });
    expect(result.total).toBe(estimateMessagesTokens(session.slice(0, 2)));
    expect(result.strippedThinking).toBe(estimateMessagesTokens([reasoning]));
    expect(result.cats.find((cat: Any) => cat.key === 'head').tok).toBe(estimateMessagesTokens([synthetic]));
  });

  it('computeCtx:仅含加密块的推理项只计结构开销,占用未知并在面板标出', () => {
    const entries = [
      message('system', 'prefix'),
      record({ type: 'reasoning', id: 'rs_1', summary: [], content: [], encrypted_content: 'A'.repeat(39820) } as never),
      record({ type: 'reasoning', id: 'rs_2', summary: [], content: [], encrypted_content: 'A'.repeat(5176) } as never),
      functionCall('c', 'inspect', '{}'),
      functionResult('c', 'done'),
    ];
    const d = cx.computeCtx({ messages: entries, toolSchemas: [], status: { context: { keepPastThinking: true } } });
    expect(d.total).toBe(estimateMessagesTokens(entries));
    expect(d.cats.find((c: Any) => c.key === 'reasoning').tok).toBe(16);
    expect(d.unknownReasoning).toBe(2);

    const { ctx } = mkCtx({ debug: false, sessions: false });
    const panel = cx.buildCtxPanel(ctx.ui, d);
    expect(panel.textContent).toContain('另有 2 条仅含加密块的推理项');
    const reasoningRow = panel.findAll('cx-row').find((row: Any) => row.textContent.includes('思维链'))!;
    expect(reasoningRow.find('cx-val').textContent).toBe('≥16');

    const dropped = cx.computeCtx({ messages: entries, toolSchemas: [], status: { context: { keepPastThinking: false } } });
    expect(dropped.unknownReasoning).toBe(0);
    expect(dropped.cats.find((c: Any) => c.key === 'reasoning').tok).toBe(0);
  });
});

// ===========================================================================
// feature 声明
// ===========================================================================

describe('诊断导出 · 文件名', () => {
  const at = new Date('2026-09-17T14:25:30');

  it('带 run id 与本地时间,非法字符换成下划线', () => {
    expect(diag.diagnosticsFileName('r-20260917-104402-c2ab', at))
      .toBe('cortico-diagnostics-r-20260917-104402-c2ab-20260917-142530.json');
    expect(diag.diagnosticsFileName('run/2026', at)).toBe('cortico-diagnostics-run_2026-20260917-142530.json');
  });

  it('没有 run id 时写 norun', () => {
    expect(diag.diagnosticsFileName(null, at)).toBe('cortico-diagnostics-norun-20260917-142530.json');
  });
});

describe('live feature 声明', () => {
  it('认领 live 路由,两条通道任一挂着就有意义', () => {
    expect(live.liveFeature.route).toBe('live');
    expect(live.liveFeature.label).toBe('控制台');
    expect([...live.liveFeature.needsAny]).toEqual(['debug', 'sessions']);
    expect(featureAvailable(live.liveFeature, { debug: true, sessions: false })).toBe(true);
    expect(featureAvailable(live.liveFeature, { debug: false, sessions: true })).toBe(true);
    expect(featureAvailable(live.liveFeature, { debug: false, sessions: false })).toBe(false);
  });
});

// ===========================================================================
// 挂载
// ===========================================================================

describe('live feature 挂载', () => {
  it('画出两层顶栏、时间线与带分类圆环的输入器', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);

    expect(root.find('liveband')).not.toBe(null);
    expect(root.find('chips')).not.toBe(null);
    expect(root.find('sesscards')).not.toBe(null);
    expect(root.find('ctxdonut')).not.toBe(null);
    expect(root.find('prompt-input-host')).not.toBe(null);
    expect(root.find('tlinner')).not.toBe(null);
    expect(sockets.map((socket) => socket.url)).toEqual([
      'ws://test/ws/debug',
      'ws://test/ws/providers/world%3Aconsole/panels/chat',
    ]);
  });

  it('分类圆环在输入器内向上打开局部面板，再次点击关闭', () => {
    const { env } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);

    const ring = root.find('ctxdonut')!;
    ring.dispatchEvent({ type: 'click' });
    expect(ring.getAttribute('aria-expanded')).toBe('true');
    expect(root.find('ctxanchor')!.find('ctxpanel')).not.toBe(null);
    ring.dispatchEvent({ type: 'click' });
    expect(ring.getAttribute('aria-expanded')).toBe('false');
    expect(root.find('ctxpanel')).toBe(null);
  });

  it('hello 帧铺出整条时间线、状态读数与 session 卡条', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, root, doc } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emit({
      t: 'hello',
      session: [
        { role: 'system', content: '前缀' },
        { role: 'user', content: '一条系统文本' },
        {
          role: 'assistant',
          content: '独白',
          reasoning_content: '思考',
          tool_calls: [{ id: 'c1', function: { name: 'look', arguments: '{"a":1}' } }],
        },
      ],
      toolSchemas: [{ name: 'look' }],
      status: { displayName: '某某', loop: { estTokens: 12345, messageCount: 3, paused: true } },
      sessions: [
        { id: 'main', label: '主意识', role: 'main', promptTokens: 100, completionTokens: 5, cacheHitTokens: 40, cacheHitRate: 0.4, calls: 2, messageCount: 3, endedAt: null },
        { id: 'f1', label: '联想', role: 'association', promptTokens: 10, completionTokens: 1, cacheHitTokens: 0, cacheHitRate: 0, calls: 1, messageCount: 1, endedAt: null },
      ],
    });

    const inner = root.find('tlinner') as FakeEl;
    // 系统前缀卡 / 系统文本块 / 一张 ASSISTANT 卡(思考 + 独白 + 工具调用是同一个 Response)
    expect(inner.children.length).toBe(3);
    expect(inner.find('syscard')).not.toBe(null);
    expect(inner.find('world')).not.toBe(null);
    const turn = inner.find('turn') as FakeEl;
    expect(turn.find('turnbody')!.children.map((n) => n.getAttribute('data-item-type')))
      .toEqual(['reasoning', 'message', 'function_call']);
    expect(turn.findAll('think-body').map((b) => b.textContent)).toEqual(['思考']);
    expect(turn.find('monolog-body')!.textContent).toBe('独白');
    expect(turn.find('toolcall')).not.toBe(null);
    // 工具卡在等结果
    expect((inner.find('toolresult') as FakeEl).className).toContain('pending');

    const chips = root.find('chips') as FakeEl;
    expect(chips.textContent).toContain('12.3k');
    expect(chips.textContent).toContain('已暂停');

    expect((root.find('sesscards') as FakeEl).children.length).toBe(2);
    // 展示名来自部署配置,只落在标题上(品牌名归外壳)
    expect(doc.title).toBe('WebUI · 某某');
  });

  it('时间线下方那行只按 core 的运行阶段显示:追加 user 消息不显示,phase 帧给出轮次与工具名,idle 收起', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    const idle = { state: 'idle', running: [], enteredAt: '2026-10-05T10:00:00+08:00' };
    sockets[0].emit({ t: 'hello', session: [{ role: 'system', content: '前缀' }], status: { loop: { phase: idle } } });
    const line = root.find('tlthink') as FakeEl;
    sockets[0].emit({ t: 'session.append', index: 1, message: { role: 'user', content: '在吗' } });
    expect(line.className).toContain('hidden');

    sockets[0].emit({ t: 'phase', phase: { state: 'tools', round: 2, running: ['walk'], enteredAt: '2026-10-05T10:00:01+08:00' } });
    expect(line.className).not.toContain('hidden');
    expect(line.textContent).toBe('执行工具 · 第 2 轮 · 运行中：walk');

    sockets[0].emit({ t: 'phase', phase: idle });
    expect(line.className).toContain('hidden');
  });

  it('工具回执按 call_id 填回等结果的那个槽位,不新开一张卡', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emit({
      t: 'hello',
      session: [
        {
          role: 'assistant',
          tool_calls: [{ id: 'c1', function: { name: 'look', arguments: '{}' } }],
        },
      ],
    });
    const inner = root.find('tlinner') as FakeEl;
    expect(inner.children.length).toBe(1);
    sockets[0].emit({
      t: 'session.append',
      index: 1,
      message: { role: 'tool', tool_call_id: 'c1', content: '看到了' },
    });
    expect(inner.children.length).toBe(1); // 没有多出一张 standalone 卡
    const slot = inner.find('toolresult') as FakeEl;
    expect(slot.className).not.toContain('pending');
    expect(slot.textContent).toContain('看到了');
    // 槽位记着是哪条 Item 填的
    expect(slot.getAttribute('data-item-type')).toBe('function_call_output');
    expect(inner.find('standalone')).toBeNull();
  });

  it.each([undefined, null, '1', -1, 0.5, 2])('追加索引 %s 无效时重新获取完整会话', (index) => {
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emit({ t: 'hello', session: [functionResult('first', '已收到')] });
    const connections = sockets.length;
    sockets[0].emitRaw(JSON.stringify({ t: 'session.append', index, message: functionResult('next', '不能追加') }));
    expect(sockets[0].closed).toBe(true);
    expect(sockets).toHaveLength(connections + 1);
    expect(sockets.at(-1)!.url).toBe(sockets[0].url);
    expect(root.find('tlinner')!.textContent).not.toContain('不能追加');
  });

  it('已收到的追加索引不会重复渲染或触发重连', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true });
    live.createLiveFeature({ env }).mount(ctx);
    const message = functionResult('first', '已收到');
    sockets[0].emit({ t: 'hello', session: [message] });
    const connections = sockets.length;
    sockets[0].emitRaw(JSON.stringify({ t: 'session.append', index: 0, message }));
    expect(sockets).toHaveLength(connections);
    expect(sockets[0].closed).toBe(false);
    expect(root.find('tlinner')!.children).toHaveLength(1);
  });

  it('对不上号的工具回执单独成卡', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].emit({ t: 'hello', session: [functionResult('orphan', '没人等它')] });
    const card = root.find('standalone') as FakeEl;
    expect(card.find('badge')!.textContent).toBe('function_call_output');
    expect(card.textContent).toContain('orphan');
    expect(card.textContent).toContain('没人等它');
  });

  it('记录上的图片附件印成缩略图,取不到字节的那张撤掉', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].emit({ t: 'hello', session: [functionResult('shot', '截图', { blobs: [
      { handle: 'log:aaaa.png', mime: 'image/png', fallbackText: '屏幕' },
      { handle: 'mem:blobs/b.jpg', mime: 'image/jpeg', fallbackText: '旧图' },
      { handle: 'log:cccc.wav', mime: 'audio/wav', fallbackText: '声音' },
    ] })] });
    const links = root.findAll('blob-thumb') as FakeEl[];
    expect(links.map((l) => l.href)).toEqual(['/api/blob?handle=log%3Aaaaa.png', '/api/blob?handle=mem%3Ablobs%2Fb.jpg']);
    expect(links[0].title).toBe('屏幕');
    links[0].dispatchEvent({ type: 'click', preventDefault: () => {} });
    const box = root.ownerDocument.body.find('lightbox') as FakeEl;
    expect(box.find('lightbox-image')).not.toBeNull();
    box.dispatchEvent({ type: 'click' });
    expect(root.ownerDocument.body.find('lightbox')).toBeNull();
    links[1].children[0].dispatchEvent({ type: 'error' });
    expect((root.findAll('blob-thumb') as FakeEl[]).map((l) => l.href)).toEqual(['/api/blob?handle=log%3Aaaaa.png']);
  });

  it('缩略图晚到撑高时间线:贴底时滚到新底部,翻看历史时不动', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true });
    live.createLiveFeature({ env }).mount(ctx);
    const shot = { handle: 'log:aaaa.png', mime: 'image/png', fallbackText: '屏幕' };
    sockets[0].emit({ t: 'hello', session: [functionResult('a', '截图', { blobs: [shot] }), functionResult('b', '截图', { blobs: [shot] })] });
    const scroll = root.find('tlscroll') as FakeEl;
    const [first, second] = (root.findAll('blob-thumb') as FakeEl[]).map((l) => l.children[0]);

    scroll.scrollHeight = 900;
    first.dispatchEvent({ type: 'load' });
    expect(scroll.scrollTop).toBe(900);

    scroll.clientHeight = 300;
    scroll.scrollTop = 100;
    scroll.dispatchEvent({ type: 'scroll' });
    scroll.scrollHeight = 1200;
    second.dispatchEvent({ type: 'load' });
    expect(scroll.scrollTop).toBe(100);
  });

  it('气泡只画模型的直接输出:speak 工具也是工具卡,事件投递帧靠右,气泡带头像', () => {
    const { session } = responseTimelineFixture();
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].emit({
      t: 'hello',
      session: [
        ...session,
        functionCall('evf_1', 'external_event_frame', '{}'),
        functionResult('evf_1', '[1 new events]\n[直播间] 看过 481'),
      ],
      toolSchemas: [{ name: 'console_send', tags: ['speak'] }, { name: 'inspect', tags: ['read'] }],
      status: { displayName: 'Yukima' },
    });
    // 带 speak 标签的工具不再画成气泡,和别的工具一样是工具卡;回执照样填回槽位
    expect(root.find('bubblewrap')).toBeNull();
    const cards = root.findAll('toolcall');
    // 卡头是 tool_name / call_id 两只键值框:键名在 kv-k,值全文在 kv-v
    const kvv = (card: FakeEl, key: string): string | null => card.find(`kv-${key}`)?.find('kv-v')?.textContent ?? null;
    expect(cards.map((c) => kvv(c, 'tool_name'))).toEqual(['inspect', 'console_send', 'external_event_frame']);
    expect(cards.map((c) => kvv(c, 'call_id'))).toEqual(['inspect_1', 'send_1', 'evf_1']);
    expect(cards[0].find('kv-tool_name')!.find('kv-k')!.textContent).toBe('tool_name');
    expect(cards[1].find('toolresult')!.textContent).toContain('已发送');
    // 只有合成调用对多一只「合成」标记框
    expect(cards.map((c) => c.find('kv-合成') !== null)).toEqual([false, false, true]);
    // 事件投递帧和别的工具调用一样待在 ASSISTANT 组里;它没有 responseId,自成一段(#10);卡带 evframe,回执填回
    const turns = root.findAll('turn');
    expect(turns).toHaveLength(2);
    expect(turns[1].find('ordinal')!.textContent).toBe(`#${session.length}`);
    expect(turns[1].find('turnbody')!.children.map((c) => c.getAttribute('data-item-id'))).toEqual([cards[2].getAttribute('data-item-id')]);
    expect(root.find('evgrp')).toBeNull();
    expect(cards.map((c) => c.className.split(' ').includes('evframe'))).toEqual([false, false, true]);
    expect(cards[2].find('toolresult')!.textContent).toContain('看过 481');
    // ASSISTANT 组:左栏头像(占位字取展示名首字)+ 组头 ASSISTANT №n;气泡不再各自带头像
    const turn = root.find('turn') as FakeEl;
    expect(turn.children.map((c) => c.className)).toEqual(['gutter avatar', 'gcol']);
    expect(turn.find('avatar-fallback')!.textContent).toBe('Y');
    expect(turn.find('turnhead')!.find('badge')!.textContent).toBe('ASSISTANT');
    expect(turn.find('turnhead')!.find('ordinal')!.textContent).toBe('#1');
    const mono = root.find('monolog') as FakeEl;
    expect(mono.find('monolog-avatar')).toBeNull();
    expect(mono.find('monolog-body')!.textContent).toBe('状态核对完成。');
    // USER 组:靠右,组头是序号 + USER,记号栏在内容列之后
    const user = root.find('usergrp') as FakeEl;
    expect(user).toBeNull(); // 这份夹具没有 user 消息
  });

  it('USER 组靠右带序号,合成首轮与 session 同画法、前后各一道分隔线', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].emit({
      t: 'hello',
      session: [message('system', '前缀'), message('user', '[system] 2 条新事件。'), message('assistant', '好。')],
      head: [message('user', '首轮输入'), message('assistant', '首轮回复')],
    });
    const inner = root.find('tlinner') as FakeEl;
    // 系统条 / 分隔线 / 首轮 USER / 首轮 ASSISTANT / 分隔线 / USER №1 / ASSISTANT №2
    expect(inner.children.map((c) => c.className.split(' ')[0])).toEqual([
      'tcard', 'divider', 'usergrp', 'tcard', 'divider', 'usergrp', 'tcard',
    ]);
    expect(inner.children[1].textContent).toContain('合成开头');
    expect(inner.children[1].className).toContain('sessionhead');
    const [ftUser, ftTurn, , user, turn] = inner.children.slice(2) as FakeEl[];
    // 首轮没有 session 序号;正式的带 №
    expect(ftUser.find('ordinal')).toBeNull();
    expect(ftTurn.find('ordinal')).toBeNull();
    expect(user.find('ordinal')!.textContent).toBe('#1');
    expect(turn.find('ordinal')!.textContent).toBe('#2');
    // USER 组:内容列在前、记号栏在后;组头写 USER
    expect(user.children.map((c) => c.className)).toEqual(['gcol r', 'gutter']);
    expect(user.find('ghead')!.find('badge')!.textContent).toBe('USER');
    expect(user.find('world')!.textContent).toBe('[system] 2 条新事件。');
    expect(user.getAttribute('data-item-type')).toBe('message');
  });

  it('坏帧只报错不炸,认不出的帧忽略', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, errors } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emitRaw('{不是 json');
    expect(errors.length).toBe(1);
    expect(() => sockets[0].emit({ t: '未来才有的帧型' })).not.toThrow();
  });

  /** 一张 ASSISTANT 卡里各块的 Item id,同一 Item 拆成几块(多段正文)只数一次。 */
  const itemIds = (turn: FakeEl): string[] => {
    const out: string[] = [];
    for (const block of turn.find('turnbody')!.children) {
      const id = block.getAttribute('data-item-id')!;
      if (out.at(-1) !== id) out.push(id);
    }
    return out;
  };

  it('同一 Response 的 Item 合成一张 ASSISTANT 卡,卡内按 output 顺序排;明文、摘要和加密载荷分别呈现', () => {
    const { response, session } = responseTimelineFixture();
    const { env, sockets } = fakeEnv();
    const { ctx, root, errors } = mkCtx({ debug: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].emit({ t: 'hello', session });
    const inner = root.find('tlinner') as FakeEl;
    // 系统前缀卡 + 一张 ASSISTANT 卡;两条回执都填回了各自的调用卡
    expect(inner.children.map((n) => n.className.split(' ').slice(0, 2).join(' '))).toEqual(['tcard syscard', 'tcard turn']);
    const turn = root.find('turn') as FakeEl;
    expect(turn.getAttribute('data-response-id')).toBe(response.id);
    expect(itemIds(turn)).toEqual(response.output.map((item) => item.id));
    const blocks = turn.find('turnbody')!.children;
    expect(blocks[0].findAll('think-body').map((body) => body.textContent)).toEqual(['先读取当前状态。\n\n再核对待处理事件。']);
    // 只有加密载荷的思考:一行「思考 🔒」,锁的 hover 说明字数,没有正文可展开
    expect(blocks[2].find('think-body')).toBeNull();
    expect(blocks[2].findAll('think-label').map((label) => label.textContent)).toEqual(['加密思考 16 字符']);
    expect(blocks[2].find('chev')).toBeNull();
    // 明文 + 加密 + 摘要:头上按字面报两种长度,摘要另起小节
    expect(blocks[4].findAll('think-label').map((label) => label.textContent)).toEqual(['可见思考 12 字', '加密思考 16 字符', '摘要']);
    expect(blocks[4].findAll('think-body').map((body) => body.textContent)).toEqual(['保留当前结果用于下一步。', '已完成状态核对。']);
    expect(blocks[0].findAll('think-label').map((label) => label.textContent)).toEqual(['可见思考 19 字']);
    // 工具调用一律是工具卡,console_send 也不例外;气泡只留给模型的直接输出
    expect(blocks[3].className).toContain('toolcall');
    expect(blocks[3].className).not.toContain('evframe');
    expect(blocks[3].find('kv-tool_name')!.find('kv-v')!.textContent).toBe('console_send');
    expect(root.find('bubblewrap')).toBeNull();
    expect(blocks[5].find('monolog-label')!.textContent).toContain('commentary');
    const answer = blocks.slice(6);
    expect(answer.map((b) => b.getAttribute('data-item-id'))).toEqual(['answer', 'answer', 'answer']);
    expect(answer.map((b) => b.find('monolog-body')!.textContent)).toEqual(['可以继续处理事件。', '该操作无法执行。', '其余结果保持有效。']);
    // final_answer 的气泡不印标签;拒绝印「拒绝」;phase 只在 hover
    expect(answer.map((b) => b.find('monolog-label')?.textContent ?? null)).toEqual([null, '拒绝', null]);
    expect(answer[0].title).toBe('assistant 正文 · final_answer');
    // 回执按 call_id 对号,与到达顺序无关
    expect(blocks[1].find('toolresult')!.textContent).toContain('队列中有 2 条事件');
    expect(blocks[3].find('toolresult')!.textContent).toContain('已发送');
    expect(root.find('standalone')).toBeNull();
    // 「原始 Item」展开这一段的标准 Item 原文(含加密载荷)
    const raw = turn.find('turnraw') as FakeEl;
    expect(raw.className).not.toContain('open');
    turn.find('rawtoggle')!.dispatchEvent({ type: 'click' });
    expect(raw.className).toContain('open');
    expect(raw.textContent).toContain('opaque-state-one');
    expect(raw.textContent).toContain('"phase": "final_answer"');
    expect(errors).toEqual([]);
  });

  it('实时追加与 hello 重载画出同一结构,回执按 call_id 填回各自的调用卡', () => {
    const { response, session } = responseTimelineFixture();
    const { env, sockets } = fakeEnv();
    const { ctx, root, errors } = mkCtx({ debug: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].emit({ t: 'hello', session: session.slice(0, 1) });
    session.slice(1).forEach((entry, i) => sockets[0].emit({ t: 'session.append', index: i + 1, message: entry }));
    const expected = response.output.map((item) => item.id);
    const check = (): void => {
      expect(root.findAll('turn')).toHaveLength(1);
      expect(itemIds(root.find('turn') as FakeEl)).toEqual(expected);
      expect(root.findAll('toolresult').map((slot) => slot.textContent)).toEqual(['队列中有 2 条事件', '已发送']);
      expect(root.find('standalone')).toBeNull();
    };
    check();
    sockets[0].emit({ t: 'session.reset', messages: session });
    check();
    sockets[0].emit({ t: 'hello', session });
    check();
    expect(errors).toEqual([]);
  });

  it('ASSISTANT 卡不越过中间的工具回执;未闭合参数与空 reasoning 保留原状态', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true });
    live.createLiveFeature({ env }).mount(ctx);
    const partial = record({ type: 'function_call', id: 'partial', call_id: 'c', name: 'inspect', arguments: '{"scope":', status: 'incomplete' }, { responseId: 'r', responseStatus: 'incomplete' });
    const empty = record({ type: 'reasoning', id: 'empty', summary: [] }, { responseId: 'r', responseStatus: 'incomplete' });
    sockets[0].emit({ t: 'hello', session: [partial, functionResult('c', '取消'), empty] });
    const turns = root.findAll('turn');
    expect(turns).toHaveLength(2);
    expect(turns.map((t) => t.getAttribute('data-response-id'))).toEqual(['r', 'r']);
    expect(turns.map((t) => t.find('turnstatus')!.textContent)).toEqual(['incomplete', 'incomplete']);
    const call = turns[0].find('toolcall') as FakeEl;
    expect(call.find('toolhead')!.textContent).toContain('incomplete');
    expect(call.textContent).toContain('{"scope":');
    expect(call.find('toolresult')!.textContent).toContain('取消');
    // 空 reasoning(无正文、无摘要、无加密载荷)不画块,但它仍算进这一段:组照开,原始 Item 里有它
    expect(turns[1].find('think')).toBeNull();
    expect(turns[1].find('turnbody')!.children).toHaveLength(0);
    expect(turns[1].className.split(' ')).toContain('empty');
    expect(turns[0].className.split(' ')).not.toContain('empty');
    turns[1].find('rawtoggle')!.dispatchEvent({ type: 'click' });
    expect(turns[1].find('turnraw')!.textContent).toContain('"id": "empty"');
  });

  it('调试通道没挂:不开它,改用 /ws/sessions 顶上,并拉一次 /api/status', async () => {
    stubFetch(() => ({ loop: { estTokens: 10 } }));
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: false, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    await flush();

    expect(sockets.map((s) => s.url)).toEqual([
      'ws://test/ws/sessions',
      'ws://test/ws/providers/world%3Aconsole/panels/chat',
    ]);
    expect(fetched).toEqual(['/api/status']);
    expect((root.find('tlinner') as FakeEl).textContent).toContain('调试通道不可用');

    sockets[0].up();
    sockets[0].emit({
      t: 'sessions',
      sessions: [
        { id: 'main', label: '主意识', role: 'main', promptTokens: 1, completionTokens: 0, cacheHitTokens: 0, cacheHitRate: null, calls: 0, messageCount: 0, endedAt: null },
      ],
    });
    expect((root.find('sesscards') as FakeEl).children.length).toBe(1);
  });

  it('两条观察通道都没挂时只保留控制台发送通道', () => {
    stubFetch(() => ({}));
    const { env, sockets } = fakeEnv();
    const { ctx } = mkCtx({ debug: false, sessions: false });
    live.createLiveFeature({ env }).mount(ctx);
    expect(sockets.map((socket) => socket.url)).toEqual([
      'ws://test/ws/providers/world%3Aconsole/panels/chat',
    ]);
  });

  it('控制台 World 拒收的帧弹出原因;问候这类普通系统提示不弹', () => {
    stubFetch(() => ({}));
    const { env, sockets } = fakeEnv();
    const { ctx, doc } = mkCtx({ debug: false, sessions: false });
    live.createLiveFeature({ env }).mount(ctx);
    const chat = sockets[0];
    chat.up();
    chat.emitRaw(JSON.stringify({ type: 'sys', text: '你好,WebUI。' }));
    expect(doc.body.findAll('toast')).toHaveLength(0);
    chat.emitRaw(JSON.stringify({ type: 'sys', kind: 'rejected', text: 'bot尚未连接,消息未送达' }));
    const toasts = doc.body.findAll('toast');
    expect(toasts).toHaveLength(1);
    expect(toasts[0].textContent).toBe('bot尚未连接,消息未送达');
  });
});

// ===========================================================================
// fork 视图
// ===========================================================================

const stamp = (at: Date): string => {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}`
    + `-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
};

describe('导出诊断', () => {
  /** 导出前的说明框里按「确认」。 */
  const confirmExport = (doc: FakeDoc): void => {
    const modal = doc.body.find('modal') as FakeEl;
    expect(modal.textContent).toContain('私人信息');
    const ok = modal.findAll('btn').find((b) => b.textContent === '确认') as FakeEl;
    ok.dispatchEvent({ type: 'click' });
  };

  it('说明包里有什么,确认后取诊断包,文件名带包里的 run id', () => {
    stubFetch(() => ({ kind: 'cortico-diagnostics', run: { id: 'r-20260917-104402-c2ab' } }));
    const { env, sockets } = fakeEnv();
    const { ctx, root, doc, errors } = mkCtx({ debug: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].emit({ t: 'hello', session: [message('user', '在吗')] });

    const button = root.find('live-export') as FakeEl;
    expect(button.textContent).not.toBe('');
    button.dispatchEvent({ type: 'click' });
    expect(fetched).not.toContain('/api/diagnostics');
    confirmExport(doc);
    return flush().then(() => {
      expect(fetched).toContain('/api/diagnostics');
      expect(doc.created.filter((el) => el.tagName === 'a').at(-1)?.download)
        .toBe('cortico-diagnostics-r-20260917-104402-c2ab-' + stamp(new Date()) + '.json');
      expect(errors).toEqual([]);
    });
  });

  it('端点取不回来时只报一条错,不静默', async () => {
    vi.stubGlobal('fetch', (url: unknown) => {
      fetched.push(String(url));
      return Promise.resolve(new Response('{"error":"没有调试通道"}', { status: 503 }));
    });
    const { env } = fakeEnv();
    const { ctx, root, doc, errors } = mkCtx({ debug: true });
    live.createLiveFeature({ env }).mount(ctx);
    (root.find('live-export') as FakeEl).dispatchEvent({ type: 'click' });
    confirmExport(doc);
    await flush();
    expect(fetched).toContain('/api/diagnostics');
    expect(errors).toHaveLength(1);
  });
});

describe('fork 视图', () => {
  const helloWithSessions = (ended: string | null) => ({
    t: 'hello',
    session: [{ role: 'system', content: '前缀' }],
    sessions: [
      { id: 'main', label: '主意识', role: 'main', promptTokens: 1, completionTokens: 0, cacheHitTokens: 0, cacheHitRate: null, calls: 0, messageCount: 1, endedAt: null },
      { id: 'f1', label: '联想', role: 'association', promptTokens: 2, completionTokens: 0, cacheHitTokens: 0, cacheHitRate: null, calls: 1, messageCount: 2, endedAt: ended },
    ],
  });

  it('点卡条切到 fork:拉一次消息、挂上轮询、横幅带返回键', async () => {
    stubFetch(() => ({ messages: [{ role: 'user', content: 'x' }], estTokens: 42 }));
    const { env, sockets } = fakeEnv();
    const { ctx, root, lifecycle } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emit(helloWithSessions(null));

    const cards = (root.find('sesscards') as FakeEl).children;
    cards[1].dispatchEvent({ type: 'click' });
    await flush();

    expect(fetched).toEqual(['/api/sessions/messages?id=f1']);
    expect(root.find('forkbanner')).not.toBe(null);
    expect((root.find('forkbanner') as FakeEl).textContent).toContain('联想');
    // 轮询是这一页唯一的定时器
    expect(vi.getTimerCount()).toBe(1);

    // 再点一次同一张卡不重复切
    cards[1].dispatchEvent({ type: 'click' });
    await flush();
    expect(fetched.length).toBe(1);

    lifecycle.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('看着 fork 时顶栏的 token 三项报它的，前面写它的名字;运行状态不变，回主视图恢复 main', async () => {
    stubFetch(() => ({ messages: [{ role: 'user', content: 'x' }], estTokens: 4200 }));
    const { env, sockets } = fakeEnv();
    const { ctx, root, lifecycle } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emit({
      ...helloWithSessions(null),
      sessions: [
        { id: 'main', label: '主意识', role: 'main', promptTokens: 50000, completionTokens: 0, cacheHitTokens: 0, cacheHitRate: 0.9, calls: 3, messageCount: 1, endedAt: null },
        { id: 'f1', label: '梦', role: 'dream', promptTokens: 1500, completionTokens: 0, cacheHitTokens: 0, cacheHitRate: 0.66, calls: 1, messageCount: 2, endedAt: null },
      ],
    });
    sockets[0].emit({ t: 'status', status: { loop: { estTokens: 12345, paused: true } } });
    const band = (): string => ((root.find('live-summary') as FakeEl).children[0]).textContent;
    expect(band()).toContain('下次提交 12.3k tok');
    expect(band()).toContain('累计输入 50.0k tok');
    // 会话卡写缓存与累计输入
    expect((root.find('sesscards') as FakeEl).children[1].textContent).toContain('缓存 66% · 累计 1500');

    (root.find('sesscards') as FakeEl).children[1].dispatchEvent({ type: 'click' });
    await flush();
    expect(band()).toContain('梦 · 下次提交 4200 tok');
    expect(band()).toContain('梦 · 累计输入 1500 tok');
    expect(band()).toContain('梦 · 缓存 66%');
    expect(band()).not.toContain('12.3k');
    // 运行状态各项仍是整个 bot 的
    expect(band()).toContain('暂停');

    (root.find('forkbanner') as FakeEl).findAll('btn')[0].dispatchEvent({ type: 'click' });
    await flush();
    expect(band()).toContain('下次提交 12.3k tok');
    expect(band()).not.toContain('梦 ·');
    lifecycle.dispose();
  });

  it('消息条数不变时仍刷新生成中的思维链', async () => {
    let calls = 0;
    stubFetch(() => ({
      messages: [
        { role: 'user', content: '画图' },
        { role: 'assistant', content: '', reasoning_content: calls++ === 0 ? '正在想' : '正在想第一层怎么铺' },
      ],
      estTokens: 8,
    }));
    const { env, sockets } = fakeEnv();
    const { ctx, root, lifecycle } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emit(helloWithSessions(null));
    (root.find('sesscards') as FakeEl).children[1].dispatchEvent({ type: 'click' });
    await flush();
    expect((root.find('tlinner') as FakeEl).textContent).toContain('正在想');

    await vi.advanceTimersByTimeAsync(3000);
    await flush();
    expect((root.find('tlinner') as FakeEl).textContent).toContain('正在想第一层怎么铺');
    lifecycle.dispose();
  });

  it('fork 轮询保留 Response Item 顺序，更新同一 Item 的摘要与加密载荷不增加伪消息', async () => {
    const fixture = responseTimelineFixture();
    let version = 0;
    stubFetch(() => {
      const entries = structuredClone(fixture.session);
      const reasoning = entries.find(entry => entry.item.id === 'reason_mixed')!.item;
      if (reasoning.type !== 'reasoning') throw new Error('Missing reasoning fixture');
      reasoning.summary = [{ type: 'summary_text', text: version ? '新的摘要' : '初始摘要' }];
      reasoning.encrypted_content = version ? 'opaque-new-state' : 'opaque';
      return { messages: entries, estTokens: 100 };
    });
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].emit(helloWithSessions(null));
    root.find('sesscards')!.children[1].dispatchEvent({ type: 'click' });
    await flush();
    const expected = fixture.response.output.map((item) => item.id);
    const ids = () => root.findAll('turn').flatMap((turn) => {
      const out: string[] = [];
      for (const block of turn.find('turnbody')!.children) {
        const id = block.getAttribute('data-item-id')!;
        if (out.at(-1) !== id) out.push(id);
      }
      return out;
    });
    expect(ids()).toEqual(expected);
    expect(root.findAll('think-body').map(body => body.textContent)).toContain('初始摘要');
    version++;
    await vi.advanceTimersByTimeAsync(3000);
    await flush();
    expect(ids()).toEqual(expected);
    expect(root.findAll('think-body').map(body => body.textContent)).toContain('新的摘要');
    expect(root.findAll('think-enc').at(-1)!.textContent).toBe(`加密思考 ${'opaque-new-state'.length} 字符`);
  });

  it('目标 session 已结束就停轮询(定格)', async () => {
    stubFetch(() => ({ messages: [], estTokens: 0 }));
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emit(helloWithSessions('2026-08-12T10:00:00Z'));
    (root.find('sesscards') as FakeEl).children[1].dispatchEvent({ type: 'click' });
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    expect((root.find('forkbanner') as FakeEl).textContent).toContain('已结束');
  });

  it('看着的 fork 结束时再取一次最终消息,之后才停轮询', async () => {
    let reply = [{ role: 'user', content: 'x' }];
    stubFetch(() => ({ messages: reply, estTokens: 1 }));
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emit(helloWithSessions(null));
    (root.find('sesscards') as FakeEl).children[1].dispatchEvent({ type: 'click' });
    await flush();
    fetched.length = 0;
    reply = [{ role: 'user', content: 'x' }, { role: 'assistant', content: '最后一句' }];
    sockets[0].emit({ t: 'sessions', sessions: helloWithSessions('2026-08-12T10:00:00Z').sessions });
    await flush();
    expect(fetched).toEqual(['/api/sessions/messages?id=f1']);
    expect(vi.getTimerCount()).toBe(0);
    expect((root.find('tlinner') as FakeEl).textContent).toContain('最后一句');
  });

  it('返回主 session:停轮询并回到主时间线', async () => {
    stubFetch(() => ({ messages: [{ role: 'user', content: 'x' }], estTokens: 1 }));
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emit(helloWithSessions(null));
    (root.find('sesscards') as FakeEl).children[1].dispatchEvent({ type: 'click' });
    await flush();
    expect(vi.getTimerCount()).toBe(1);

    const back = (root.find('forkbanner') as FakeEl).children[1];
    back.dispatchEvent({ type: 'click' });
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    expect(root.find('forkbanner')).toBe(null);
    expect((root.find('tlinner') as FakeEl).find('syscard')).not.toBe(null);
  });
});

// ===========================================================================
// 卸载
// ===========================================================================

describe('live feature 卸载', () => {
  it('unmount:连接关掉、退避定时器清掉、监听归零', async () => {
    stubFetch(() => ({ messages: [], estTokens: 0 }));
    const { env, sockets, timers } = fakeEnv();
    const { ctx, root, lifecycle } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emit({ t: 'hello', session: [{ role: 'system', content: '前缀' }] });

    const view = root.children[0];
    expect(view.totalListeners()).toBeGreaterThan(0);

    // 掉线一次:退避定时器排上
    sockets[0].readyState = 3;
    sockets[0].onclose?.({});
    expect(timers.size).toBe(1);

    lifecycle.dispose();
    expect(timers.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(view.totalListeners()).toBe(0);
    expect(sockets.every((s) => s.closed || s.readyState === 3)).toBe(true);
  });

  it('卸载后再来的帧不会往已经拆掉的界面里写', () => {
    const { env, sockets } = fakeEnv();
    const { ctx, root, lifecycle } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    lifecycle.dispose();
    const before = (root.find('tlinner') as FakeEl).textContent;
    sockets[0].emit({ t: 'hello', session: [{ role: 'system', content: '前缀' }] });
    expect((root.find('tlinner') as FakeEl).textContent).toBe(before);
  });
});

describe('开场引导', () => {
  // 判据是部署目录里那个一次性标记,不是 session 或事件游标:全新部署起来就有一条系统前缀和
  // 一条 session 开场事件。
  const fresh = {
    t: 'hello',
    session: [{ role: 'system', content: '前缀' }],
    head: [],
    toolSchemas: [],
    status: { displayName: 'Cortico Bot', latestEventCursor: 1, onboardingPending: true },
    sessions: [],
  };

  const mountWith = (frame: unknown): { root: FakeEl; sockets: Any[] } => {
    const { env, sockets } = fakeEnv();
    const { ctx, root } = mkCtx({ debug: true, sessions: true });
    live.createLiveFeature({ env }).mount(ctx);
    sockets[0].up();
    sockets[0].emit(frame);
    return { root, sockets };
  };

  it('标记还在时,时间线上方出现三条引导;没有端点就按不动那颗按钮', () => {
    const { root } = mountWith(fresh);

    const ob = root.find('onboarding')!;
    expect(ob).not.toBe(null);
    // 开场白单独一条,没有按钮;其余四条各带一颗。
    expect(ob.findAll('monolog').length).toBe(5);
    expect(ob.findAll('ob-acts').length).toBe(4);
    // 最后一条的按钮:没有端点按不动
    expect(ob.findAll('ob-acts').at(-1)!.children[0].disabled).toBe(true);
  });

  it('当前供应商随状态帧更新，缺失时显示空态且不另查供应商列表', () => {
    const { root, sockets } = mountWith(fresh);
    expect(root.find('live-connection-value')!.textContent).toBe('未选择模型供应商');
    const modelConnection = { name: 'Alpha', model: 'test-model', module: 'fixture', moduleTitle: 'Fixture', baseUrl: 'https://example.invalid', ready: true };
    sockets[0].emit({ t: 'status', status: { modelConnection, onboardingPending: true } });
    expect(root.find('live-connection-value')!.textContent).toBe('Alpha · test-model');
    expect(root.find('live-connection')!.title).toContain('https://example.invalid');
    expect(root.findAll('ob-acts').at(-1)!.children[0].disabled).toBe(false);
    sockets[0].emit({ t: 'status', status: { modelConnection: { ...modelConnection, name: 'Beta', model: 'other-model' } } });
    expect(root.find('live-connection-value')!.textContent).toBe('Beta · other-model');
    expect(fetched).not.toContain('/api/providers');
  });

  it('引导在场时不画系统前缀那张卡,收起后回来', () => {
    stubFetch(() => ({}));
    const { root } = mountWith(fresh);
    expect(root.find('syscard')).toBe(null);

    submitted[0]?.('在吗', []);
    expect(root.find('syscard')).not.toBe(null);
  });

  it('没有标记就不出现:session 空不空、事件多少都不管', () => {
    const { root } = mountWith({ ...fresh, session: [], status: { displayName: 'Cortico Bot', latestEventCursor: 0 } });

    expect(root.find('onboarding')).toBe(null);
  });

  it('操作员自己发话就收起,并销掉标记', async () => {
    stubFetch(() => ({}));
    const { root } = mountWith(fresh);
    expect(root.find('onboarding')).not.toBe(null);

    submitted[0]?.('在吗', []);
    await flush();

    expect(root.find('onboarding')).toBe(null);
    expect(fetched).toContain('/api/onboarding/dismiss');
  });

  it('按下按钮:先让运行继续,再把按钮上的字送上控制台通道,然后收起', async () => {
    stubFetch(() => ({}));
    const { root, sockets } = mountWith(fresh);
    const sent: string[] = [];
    sockets[1].send = (raw: string): void => { sent.push(raw); };
    sockets[1].up();

    root.findAll('ob-acts').at(-1)!.children[0].dispatchEvent({ type: 'click' });
    await flush();

    expect(fetched).toContain('/api/run/resume');
    const greet = JSON.parse(sent.at(-1)!) as { type: string; label: string };
    expect(greet.type).toBe('greet');
    expect(greet.label.length).toBeGreaterThan(0);
    expect(root.find('onboarding')).toBe(null);
    expect(fetched).toContain('/api/onboarding/dismiss');
  });

  it('状态帧还报着 pending 也不会再冒出来', () => {
    stubFetch(() => ({}));
    const { root, sockets } = mountWith(fresh);
    submitted[0]?.('在吗', []);
    expect(root.find('onboarding')).toBe(null);

    sockets[0].emit({ t: 'status', status: { displayName: 'Cortico Bot', onboardingPending: true } });
    expect(root.find('onboarding')).toBe(null);
  });
});
