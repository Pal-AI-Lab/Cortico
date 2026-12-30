/**
 * 用量、成本与定价页验证组合展开、寻址、配色分级和格式化。
 * 变量形式的动态 import 避免根 tsconfig 纳入 DOM 代码；浏览器类型由 tsconfig.web.json 检查。
 * 迷你 DOM 支持图表与 tooltip 所需的 classList、style、createElementNS；DOM 用例覆盖渲染、capabilities 门控以及卸载后的定时器和浮层释放。
 */

import { describe, expect, it, vi, afterEach } from 'vitest';
import { extendMiniElement } from './mini-dom.ts';

const CHART = '../../src/web/client/features/usage/chart.ts';
const RANGE = '../../src/web/client/features/usage/range.ts';
const LABELS = '../../src/web/client/features/usage/labels.ts';
const TOOLTIP = '../../src/web/client/features/usage/tooltip.ts';
const STATE = '../../src/web/client/features/usage/state.ts';
const USAGE = '../../src/web/client/features/usage/index.ts';
const ACTIVITY = '../../src/web/client/features/usage/activity.ts';
const FEATURE = '../../src/web/client/features/feature.ts';
const UI = '../../src/web/client/ui/index.ts';
const LIFECYCLE = '../../src/web/client/core/lifecycle.ts';
const THEME = '../../src/web/client/theme/studio.ts';
const PALETTE = '../../src/web/client/theme/palette.ts';

type Any = any;

// ---------------------------------------------------------------------------
// 迷你 DOM 桩
// ---------------------------------------------------------------------------

type Listener = (ev: Any) => void;
interface ListenOptions { signal?: AbortSignal; once?: boolean }

class Listeners {
  private map = new Map<string, Listener[]>();
  add(type: string, fn: Listener, opts?: ListenOptions): void {
    if (opts?.signal?.aborted) return;
    const wrapped: Listener = opts?.once ? (ev) => { this.remove(type, wrapped); fn(ev); } : fn;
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
}

/** class 列表。桩里就是 `className` 那根字符串的读写视图。 */
class ClassList {
  constructor(private readonly el: FakeEl) {}
  private get parts(): string[] {
    return this.el.className.split(' ').filter((s) => s !== '');
  }
  private set(parts: string[]): void {
    this.el.className = parts.join(' ');
  }
  contains(c: string): boolean { return this.parts.includes(c); }
  add(...cs: string[]): void {
    const p = this.parts;
    for (const c of cs) if (!p.includes(c)) p.push(c);
    this.set(p);
  }
  remove(...cs: string[]): void {
    this.set(this.parts.filter((c) => !cs.includes(c)));
  }
  toggle(c: string, force?: boolean): boolean {
    const on = force === undefined ? !this.contains(c) : force;
    if (on) this.add(c); else this.remove(c);
    return on;
  }
}

class FakeEl {
  readonly tagName: string;
  readonly ownerDocument: FakeDoc;
  readonly nodeType = 1;
  className = '';
  /** 元素上的自由属性（`type` / `value` / `min` / `step` …）在桩里就是普通字段。 */
  type = '';
  value = '';
  checked = false;
  disabled = false;
  placeholder = '';
  title = '';
  rows = 0;
  colSpan = 1;
  spellcheck = true;
  min = '';
  max = '';
  step = '';
  open = false;
  innerHTML = '';
  /** 布局：桩里没有真实布局，测试自己写死 */
  clientWidth = 0;
  clientHeight = 0;
  offsetWidth = 0;
  offsetHeight = 0;
  offsetLeft = 0;
  offsetTop = 0;
  scrollTop = 0;
  scrollHeight = 0;
  inert = false;
  hidden = false;
  readOnly = false;
  tabIndex = 0;
  /** `style.left = …` 与 `style.setProperty('--x', …)` 两种写法都要认（后者是主题在用）。 */
  style: Any = {
    setProperty(this: Any, k: string, v: string): void { this[k] = v; },
    removeProperty(this: Any, k: string): void { delete this[k]; },
  };
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  attrs = new Map<string, string>();
  /** `data-*` 的对侧。主题工作室往根元素上写 `dataset.colorMode`。 */
  dataset: Record<string, string> = {};
  listeners = new Listeners();
  ownText = '';
  readonly classList = new ClassList(this);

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
  get firstChild(): FakeEl | null { return this.children[0] ?? null; }
  get firstElementChild(): FakeEl | null { return this.children[0] ?? null; }
  get lastChild(): FakeEl | null { return this.children[this.children.length - 1] ?? null; }

  appendChild(node: FakeEl): FakeEl {
    node.parent?.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = this;
    this.children.push(node);
    return node;
  }
  append(...nodes: FakeEl[]): void { for (const n of nodes) this.appendChild(n); }
  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children.slice()) c.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  removeChild(node: FakeEl): FakeEl { node.remove(); return node; }
  replaceWith(node: FakeEl): void {
    const parent = this.parent!;
    node.remove();
    parent.children.splice(parent.children.indexOf(this), 1, node);
    node.parent = parent;
    this.parent = null;
  }
  /** 只认 `.class` 与标签名两种选择器，够用量页用。 */
  querySelector(sel: string): FakeEl | null {
    return sel.startsWith('.') ? this.find(sel.slice(1)) : this.findTag(sel);
  }
  querySelectorAll(sel: string): FakeEl[] {
    return sel.startsWith('.') ? this.findAll(sel.slice(1)) : this.findAllTag(sel);
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  /** `class` 与 `className` 是同一份真相（SVG 那边只能走 setAttribute）。 */
  setAttribute(k: string, v: string): void {
    if (k === 'class') { this.className = v; return; }
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    if (k === 'class') return this.className;
    return this.attrs.get(k) ?? null;
  }
  focus(): void {}
  select(): void {}
  getBoundingClientRect(): { width: number; height: number } { return { width: 120, height: 60 }; }
  addEventListener(type: string, fn: Listener, opts?: ListenOptions): void {
    this.listeners.add(type, fn, opts);
  }
  removeEventListener(type: string, fn: Listener): void { this.listeners.remove(type, fn); }
  dispatchEvent(ev: Any): void {
    if (ev.target === undefined) ev.target = this;
    let node: FakeEl | null = this;
    while (node) { node.listeners.fire(ev.type, ev); node = node.parent; }
  }
  countListeners(type: string): number { return this.listeners.count(type); }

  /** 递归找第一个 class 含某个词的后代 */
  find(cls: string): FakeEl | null {
    for (const c of this.children) {
      if (c.classList.contains(cls)) return c;
      const hit = c.find(cls);
      if (hit) return hit;
    }
    return null;
  }
  /** 递归收集所有 class 含某个词的后代 */
  findAll(cls: string): FakeEl[] {
    const out: FakeEl[] = [];
    for (const c of this.children) {
      if (c.classList.contains(cls)) out.push(c);
      out.push(...c.findAll(cls));
    }
    return out;
  }
  findTag(tag: string): FakeEl | null {
    for (const c of this.children) {
      if (c.tagName === tag) return c;
      const hit = c.findTag(tag);
      if (hit) return hit;
    }
    return null;
  }
  findAllTag(tag: string): FakeEl[] {
    const out: FakeEl[] = [];
    for (const c of this.children) {
      if (c.tagName === tag) out.push(c);
      out.push(...c.findAllTag(tag));
    }
    return out;
  }
  /**
   * 按文字找一颗按钮。**不能用"文本等于某串的第一个后代"**：包着按钮的
   * `.rowbar` 文本也等于那串，而事件是往上冒的，点在包装上什么都不会发生。
   */
  findButton(text: string): FakeEl | null {
    for (const b of this.findAllTag('button')) if (b.textContent === text) return b;
    return null;
  }
}

/** 记下每个观察者，测试手动触发尺寸变化。 */
class FakeResizeObserver {
  static live: FakeResizeObserver[] = [];
  targets: FakeEl[] = [];
  constructor(private readonly fn: () => void) { FakeResizeObserver.live.push(this); }
  observe(el: FakeEl): void { this.targets.push(el); }
  disconnect(): void {
    this.targets = [];
    FakeResizeObserver.live.splice(FakeResizeObserver.live.indexOf(this), 1);
  }
  /** 给观察 `el` 的观察者发一次尺寸变化。 */
  static resize(el: FakeEl): void {
    for (const o of FakeResizeObserver.live.slice()) if (o.targets.includes(el)) o.fn();
  }
}

/** 同一份 window 上的 localStorage 由多次挂载共享，用来验证偏好跨页面存活。 */
class FakeStorage {
  private map = new Map<string, string>();
  getItem(k: string): string | null { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string): void { this.map.set(k, String(v)); }
}

class FakeWindow {
  innerWidth = 1200;
  innerHeight = 800;
  listeners = new Listeners();
  localStorage = new FakeStorage();
  ResizeObserver = FakeResizeObserver;
  requestAnimationFrame(fn: () => void): number { fn(); return 0; }
  setTimeout(fn: () => void, ms: number): unknown { return setTimeout(fn, ms); }
  /** 主题变量表。`themeColor` 读的就是它。 */
  vars: Record<string, string> = { '--chart-1': '#336699', '--ink-dim': '#777777' };
  addEventListener(type: string, fn: Listener, opts?: ListenOptions): void {
    this.listeners.add(type, fn, opts);
  }
  removeEventListener(type: string, fn: Listener): void { this.listeners.remove(type, fn); }
  dispatchEvent(ev: Any): void { this.listeners.fire(ev.type, ev); }
  countListeners(type: string): number { return this.listeners.count(type); }
  getComputedStyle(): { getPropertyValue(k: string): string } {
    const vars = this.vars;
    return { getPropertyValue: (k: string): string => vars[k] ?? '' };
  }
}

extendMiniElement(FakeEl);

class FakeDoc {
  listeners = new Listeners();
  body: FakeEl;
  documentElement: FakeEl;
  defaultView: Any;
  constructor(view: Any = new FakeWindow()) {
    this.body = new FakeEl('body', this);
    this.documentElement = new FakeEl('html', this);
    this.defaultView = view;
  }
  createElement(tag: string): FakeEl { return new FakeEl(tag, this); }
  /** 首页注入的主题记录在这套假 DOM 里不存在。 */
  getElementById(_id: string): null { return null; }
  createElementNS(_ns: string, tag: string): FakeEl { return new FakeEl(tag, this); }
  addEventListener(type: string, fn: Listener, opts?: ListenOptions): void {
    this.listeners.add(type, fn, opts);
  }
  removeEventListener(type: string, fn: Listener): void { this.listeners.remove(type, fn); }
  dispatchEvent(ev: Any): void { this.listeners.fire(ev.type, ev); }
}

function fakeMemo(): Any {
  const store: Record<string, unknown> = {};
  return {
    get<T>(k: string, d: T): T { return k in store ? (store[k] as T) : d; },
    set(k: string, v: unknown): void { store[k] = v; },
  };
}

// ---------------------------------------------------------------------------
// 假 fetch
// ---------------------------------------------------------------------------

interface Routes { [prefix: string]: unknown }

const seen: string[] = [];

function stubFetch(routes: Routes, fail?: string): void {
  vi.stubGlobal('fetch', (url: unknown) => {
    const u = String(url);
    seen.push(u);
    if (fail && u.startsWith(fail)) {
      return Promise.resolve({
        ok: false, status: 500,
        text: () => Promise.resolve(JSON.stringify({ error: '炸了' })),
      });
    }
    const hit = Object.keys(routes).find((k) => u.startsWith(k));
    return Promise.resolve({
      ok: true, status: 200,
      text: () => Promise.resolve(JSON.stringify(hit ? routes[hit] : {})),
    });
  });
}

/** 让所有已 resolve 的微任务跑完（假 fetch 全是微任务，不用等真时钟）。 */
async function flush(times = 12): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

// ---------------------------------------------------------------------------
// 造一份 FeatureContext
// ---------------------------------------------------------------------------

async function mkCtx(caps: Record<string, boolean> = {}, view: Any = new FakeWindow()): Promise<Any> {
  const { createWebUi } = (await import(UI)) as Any;
  const { Lifecycle } = (await import(LIFECYCLE)) as Any;
  const doc = new FakeDoc(view);
  const root = doc.createElement('div');
  doc.body.appendChild(root);
  const lifecycle = new Lifecycle();
  const guards: Array<() => string | null> = [];
  const ui = createWebUi({
    memo: fakeMemo(), overlayHost: doc.body, doc, signal: lifecycle.signal,
  });
  const ctx = {
    root, lifecycle, signal: lifecycle.signal, ui,
    router: {
      addLeaveGuard(fn: () => string | null) {
        guards.push(fn);
        return { dispose: (): void => { guards.splice(guards.indexOf(fn), 1); } };
      },
    },
    route: { segments: [], query: {}, raw: '' },
    capabilities: caps,
    onError: vi.fn(),
  };
  return { ctx, doc, root, lifecycle, guards, win: doc.defaultView as FakeWindow };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  seen.length = 0;
  FakeResizeObserver.live.length = 0;
  // 主题工作室是进程级单例；每条用例给它一份干净的，免得互相看见对方的假文档
  const { disposeThemeStudio } = (await import(THEME)) as Any;
  disposeThemeStudio();
});

// ---------------------------------------------------------------------------
// 样本数据
// ---------------------------------------------------------------------------

const accum = (o: Partial<Record<string, number>> = {}): Any => ({
  calls: 0, promptTokens: 0, completionTokens: 0,
  cacheHitTokens: 0, cacheMissTokens: 0, reasoningTokens: 0,
  cost: 0, costCacheHit: 0, costCacheMiss: 0, costOutput: 0, ...o,
});

/** 两个桶 × 两个角色 × 两个模型，数字都挑得能一眼验算。 */
function sample(): Any {
  const p1 = {
    bucket: '2026-08-01',
    ...accum({
      calls: 4, promptTokens: 1000, completionTokens: 200, cacheHitTokens: 800,
      cacheMissTokens: 200, reasoningTokens: 50, cost: 3,
      costCacheHit: 1, costCacheMiss: 1, costOutput: 1,
    }),
    byRole: {
      alpha: accum({ calls: 3, cost: 2, costCacheHit: 1, costOutput: 1, cacheHitTokens: 600, completionTokens: 150 }),
      beta: accum({ calls: 1, cost: 1, costCacheMiss: 1, cacheMissTokens: 200, completionTokens: 50 }),
    },
    byModel: {
      'm-big': accum({ calls: 3, cost: 2.5 }),
      'm-small': accum({ calls: 1, cost: 0.5 }),
    },
    byRoleModel: {
      alpha: { 'm-big': accum({ calls: 3, cost: 2, costCacheHit: 1, costOutput: 1 }) },
      beta: { 'm-small': accum({ calls: 1, cost: 1, costCacheMiss: 1 }) },
    },
    byWorld: { qq: accum({ calls: 3, cost: 2, costOutput: 2 }) },
    unattributed: accum({ calls: 2, cost: 1, costCacheHit: 1 }),
    byWorldModel: { qq: { 'm-big': accum({ calls: 3, cost: 2, costOutput: 2 }) } },
    unattributedByModel: { 'm-big': accum({ calls: 1, cost: 0.5 }), 'm-small': accum({ calls: 1, cost: 0.5, costCacheHit: 0.5 }) },
  };
  const p2 = {
    bucket: '2026-08-02',
    ...accum({ calls: 2, promptTokens: 500, completionTokens: 100, cacheHitTokens: 400, cacheMissTokens: 100, cost: 1, costCacheHit: 0.5, costOutput: 0.5 }),
    byRole: { alpha: accum({ calls: 2, cost: 1, costCacheHit: 0.5, costOutput: 0.5 }) },
    byModel: { 'm-big': accum({ calls: 2, cost: 1 }) },
    byRoleModel: { alpha: { 'm-big': accum({ calls: 2, cost: 1 }) } },
    byWorld: { qq: accum({ calls: 1, cost: 0.5 }) },
    unattributed: accum({ calls: 1, cost: 0.5 }),
    byWorldModel: { qq: { 'm-big': accum({ calls: 1, cost: 0.5 }) } },
    unattributedByModel: { 'm-big': accum({ calls: 1, cost: 0.5 }) },
  };
  return {
    currency: 'USD',
    bucket: 'day',
    from: '2026-08-01',
    to: '2026-08-02',
    series: [p1, p2],
    totals: {
      key: 'total',
      ...accum({
        calls: 6, promptTokens: 1500, completionTokens: 300, cacheHitTokens: 1200,
        cacheMissTokens: 300, reasoningTokens: 50, cost: 4,
        costCacheHit: 1.5, costCacheMiss: 1, costOutput: 1.5,
      }),
      cacheHitRate: 0.8,
    },
    byRole: [
      { key: 'alpha', label: '甲', ...accum({ calls: 5, cost: 3 }), cacheHitRate: 0.9 },
      { key: 'beta', ...accum({ calls: 1, cost: 1 }), cacheHitRate: null },
    ],
    byModel: [
      { key: 'm-big', ...accum({ calls: 5, cost: 3.5 }), cacheHitRate: 0.8 },
      { key: 'm-small', ...accum({ calls: 1, cost: 0.5 }), cacheHitRate: 0.1 },
    ],
    byInstance: [
      { key: 'conn-a', ...accum({ calls: 6, cost: 4 }), cacheHitRate: 0.8 },
    ],
    byWorld: [
      { key: 'qq', ...accum({ calls: 4, cost: 2.5 }), cacheHitRate: 0.8 },
    ],
    unattributed: { key: 'unattributed', ...accum({ calls: 2, cost: 1.5 }), cacheHitRate: null },
    dailyTokens: [{ day: '2026-08-01', tokens: 1200 }, { day: '2026-08-02', tokens: 600 }],
  };
}

// ---------------------------------------------------------------------------
// 纯函数：取值归一
// ---------------------------------------------------------------------------

describe('取值归一', () => {
  it('uMetricVal：token 是输入+输出，空对象一律 0（不是 NaN）', async () => {
    const c = (await import(CHART)) as Any;
    const o = accum({ cost: 1.5, calls: 3, promptTokens: 10, completionTokens: 4 });
    expect(c.uMetricVal(o, 'cost')).toBe(1.5);
    expect(c.uMetricVal(o, 'calls')).toBe(3);
    expect(c.uMetricVal(o, 'tokens')).toBe(14);
    expect(c.uMetricVal(null, 'cost')).toBe(0);
    expect(c.uMetricVal({}, 'tokens')).toBe(0);
  });

  it('uTypeVal：cost 走三档成本，其余走三档 token（输出档是 completionTokens）', async () => {
    const c = (await import(CHART)) as Any;
    const o = accum({
      costCacheHit: 1, costCacheMiss: 2, costOutput: 3,
      cacheHitTokens: 10, cacheMissTokens: 20, completionTokens: 30,
    });
    expect([c.uTypeVal(o, 'cacheHit', 'cost'), c.uTypeVal(o, 'cacheMiss', 'cost'), c.uTypeVal(o, 'output', 'cost')])
      .toEqual([1, 2, 3]);
    expect([c.uTypeVal(o, 'cacheHit', 'tokens'), c.uTypeVal(o, 'cacheMiss', 'tokens'), c.uTypeVal(o, 'output', 'tokens')])
      .toEqual([10, 20, 30]);
  });

  it('cacheRateOf：分母为 0 给 null，不是 0——"没有输入"与"一次没命中"不是一回事', async () => {
    const c = (await import(CHART)) as Any;
    expect(c.cacheRateOf(accum({ cacheHitTokens: 3, cacheMissTokens: 1 }))).toBe(0.75);
    expect(c.cacheRateOf(accum({ cacheHitTokens: 0, cacheMissTokens: 5 }))).toBe(0);
    expect(c.cacheRateOf(accum())).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 纯函数：组合展开与寻址
// ---------------------------------------------------------------------------

describe('buildComposites / compVal', () => {
  it('无维度 → 一根合计柱（[[]]，不是空数组）', async () => {
    const c = (await import(CHART)) as Any;
    const combos = c.buildComposites(sample(), [], 'cost');
    expect(combos).toEqual([[]]);
    expect(c.compId([])).toBe('');
    expect(c.compLabel(sample(), [])).toBe('合计');
  });

  it('三维全开 → 笛卡尔积，且顺序恒为 类型 > 角色 > 模型', async () => {
    const c = (await import(CHART)) as Any;
    const d = sample();
    const dims = c.activeDims({ type: true, role: true, model: true }, 'cost');
    expect(dims).toEqual(['type', 'role', 'model']);
    const combos = c.buildComposites(d, dims, 'cost');
    expect(combos.length).toBe(3 * 2 * 2);
    expect(combos[0].map((x: Any) => x.dim)).toEqual(['type', 'role', 'model']);
    // 勾选顺序不影响嵌套序
    expect(c.activeDims({ model: true, role: true }, 'cost')).toEqual(['role', 'model']);
    // 调用次数没有类型档，按 World 叠起来会超过合计：两者都被忽略
    expect(c.activeDims({ type: true, role: true }, 'calls')).toEqual(['role']);
    expect(c.activeDims({ type: true, world: true }, 'tokens')).toEqual(['type', 'world']);
    expect(c.activeDims({ world: true }, 'calls')).toEqual([]);
  });

  it('World 维：各 World 在前，未归属末格，寻址走桶里的 byWorld 与 unattributed', async () => {
    const c = (await import(CHART)) as Any;
    const d = sample();
    const p = d.series[0];
    expect(c.buildComposites(d, ['world'], 'cost').map((comp: Any) => comp[0].key)).toEqual(['qq', c.UNATTRIBUTED_KEY]);
    expect(c.compLabel(d, [{ dim: 'world', key: c.UNATTRIBUTED_KEY }])).toBe('未归属');
    expect(c.compVal(p, [{ dim: 'world', key: 'qq' }], 'cost')).toBe(2);
    expect(c.compVal(p, [{ dim: 'world', key: c.UNATTRIBUTED_KEY }], 'cost')).toBe(1);
    expect(c.compVal(p, [{ dim: 'type', key: 'output' }, { dim: 'world', key: 'qq' }], 'cost')).toBe(2);
    expect(c.compVal(p, [{ dim: 'world', key: 'ghost' }], 'cost')).toBe(0);
    // 与模型同选时走 byWorldModel,未归属走 unattributedByModel
    expect(c.compVal(p, [{ dim: 'world', key: 'qq' }, { dim: 'model', key: 'm-big' }], 'cost')).toBe(2);
    expect(c.compVal(p, [{ dim: 'world', key: 'qq' }, { dim: 'model', key: 'm-small' }], 'cost')).toBe(0);
    expect(c.compVal(p, [{ dim: 'world', key: c.UNATTRIBUTED_KEY }, { dim: 'model', key: 'm-small' }], 'cost')).toBe(0.5);
  });

  it('键多于调色板颜色数时，前面少一个的键各占一格，其余按当前指标合成「其他」，值是各键之和', async () => {
    const c = (await import(CHART)) as Any;
    const { U_PALETTE } = (await import(LABELS)) as Any;
    const n = U_PALETTE.length;
    const keys = Array.from({ length: n + 2 }, (_, i) => 'w' + i);
    const d = {
      ...sample(),
      // 成本按 w0 最高依次递减;token 反过来
      byWorld: keys.map((key, i) => ({ key, ...accum({ calls: 1, cost: n + 2 - i, promptTokens: i + 1 }), cacheHitRate: null })),
      unattributed: { key: 'unattributed', ...accum({ calls: 1, cost: 0.5, promptTokens: 1 }), cacheHitRate: null },
    };
    const p = { bucket: '2026-08-01', ...accum({}), byWorld: Object.fromEntries(keys.map((key, i) => [key, accum({ cost: i })])), unattributed: accum({}) };
    const parts = c.dimParts(d, 'world', 'cost');
    expect(parts.map((x: Any) => x.key)).toEqual([...keys.slice(0, n - 1), c.FOLD_KEY, c.UNATTRIBUTED_KEY]);
    const fold = parts[n - 1];
    expect(fold.keys).toEqual(keys.slice(n - 1));
    expect(c.compLabel(d, [fold])).toBe('其他 3 项');
    expect(c.compVal(p, [fold], 'cost')).toBe((n - 1) + n + (n + 1));
    // 换成 token 后排名反过来，合进「其他」的是成本最高的几个
    expect(c.dimParts(d, 'world', 'tokens')[n - 1].keys).toEqual(['w2', 'w1', 'w0']);
    // 正好占满调色板时不合并
    expect(c.dimParts({ ...d, byWorld: d.byWorld.slice(0, n) }, 'world', 'cost').some((x: Any) => x.keys)).toBe(false);
  });

  it('compScopeAccum：角色+模型走交叉表，单维走单维表，无维度就是整个桶', async () => {
    const c = (await import(CHART)) as Any;
    const p = sample().series[0];
    expect(c.compScopeAccum(p, []).calls).toBe(4);
    expect(c.compScopeAccum(p, [{ dim: 'role', key: 'alpha' }]).calls).toBe(3);
    expect(c.compScopeAccum(p, [{ dim: 'model', key: 'm-small' }]).calls).toBe(1);
    expect(c.compScopeAccum(p, [{ dim: 'role', key: 'alpha' }, { dim: 'model', key: 'm-big' }]).calls).toBe(3);
    // 交叉格里没有的组合 → undefined（而不是掉回单维表，那会把值算重）
    expect(c.compScopeAccum(p, [{ dim: 'role', key: 'alpha' }, { dim: 'model', key: 'm-small' }])).toBeUndefined();
  });

  it('compVal：类型维只改"取哪一档"，不改寻址；寻址落空给 0', async () => {
    const c = (await import(CHART)) as Any;
    const p = sample().series[0];
    expect(c.compVal(p, [], 'cost')).toBe(3);
    expect(c.compVal(p, [{ dim: 'type', key: 'cacheHit' }], 'cost')).toBe(1);
    expect(c.compVal(p, [{ dim: 'type', key: 'output' }, { dim: 'role', key: 'alpha' }], 'cost')).toBe(1);
    expect(c.compVal(p, [{ dim: 'role', key: 'ghost' }], 'cost')).toBe(0);
  });

  it('compId 用不会出现在键里的分隔符，两段拼不出同一个 id', async () => {
    const c = (await import(CHART)) as Any;
    const a = c.compId([{ dim: 'role', key: 'a' }, { dim: 'model', key: 'b' }]);
    const b = c.compId([{ dim: 'role', key: 'a:model' }, { dim: 'model', key: 'b' }]);
    expect(a).not.toBe(b);
    expect(a.includes('␟')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 纯函数：标签与配色（这里钉的是"框架不认识任何角色名"）
// ---------------------------------------------------------------------------

describe('标签与配色', () => {
  it('角色/模型的显示名只来自数据里的 label，给不出就原样显示 id', async () => {
    const c = (await import(CHART)) as Any;
    const d = sample();
    expect(c.dimKeyLabel(d, 'role', 'alpha')).toBe('甲');   // 声明方给了
    expect(c.dimKeyLabel(d, 'role', 'beta')).toBe('beta');  // 没给 → id 原文
    expect(c.dimKeyLabel(d, 'role', 'never-seen')).toBe('never-seen');
    expect(c.dimKeyLabel(d, 'model', 'm-big')).toBe('m-big');
    // 三档成本分量是框架自己的记账口径，有固定中文名
    expect(c.dimKeyLabel(d, 'type', 'cacheHit')).toBe('命中缓存');
  });

  it('paletteSeats：键数不超过调色板时颜色各不相同，与键的先后无关；去掉一个键不会让其余的键全部换色', async () => {
    const c = (await import(CHART)) as Any;
    const { U_PALETTE } = (await import(LABELS)) as Any;
    const keys = Array.from({ length: U_PALETTE.length }, (_, i) => 'world-' + i);
    const seats = c.paletteSeats(keys);
    expect(new Set(seats.values()).size).toBe(U_PALETTE.length);
    expect([...c.paletteSeats([...keys].reverse())].sort()).toEqual([...seats].sort());
    const fewer = c.paletteSeats(keys.slice(1));
    const moved = keys.slice(1).filter((k) => fewer.get(k) !== seats.get(k));
    expect(moved.length).toBeLessThan(keys.length - 1);
  });

  it('hexToHsl：三位简写展开，灰色的饱和度是 0', async () => {
    const c = (await import(PALETTE)) as Any;
    expect(c.hexToHsl('#ffffff')).toEqual({ h: 0, s: 0, l: 100 });
    expect(c.hexToHsl('#000000')).toEqual({ h: 0, s: 0, l: 0 });
    expect(c.hexToHsl('#808080').s).toBe(0);
    expect(c.hexToHsl('#f00')).toEqual(c.hexToHsl('#ff0000'));
    const red = c.hexToHsl('#ff0000');
    expect(Math.round(red.h)).toBe(0);
    expect(Math.round(red.s)).toBe(100);
    expect(Math.round(c.hexToHsl('#00ff00').h)).toBe(120);
    expect(Math.round(c.hexToHsl('#0000ff').h)).toBe(240);
  });

  it('compositeColors：无维度给一个 CSS 变量；同色系内按位次分明度，且钳在可读区间', async () => {
    const c = (await import(CHART)) as Any;
    const d = sample();
    const flat = c.compositeColors([[]], [], () => '#336699');
    expect(flat['']).toBe('var(--accent-2)');

    const dims = ['role', 'model'];
    const combos = c.buildComposites(d, dims, 'cost');
    const colors = c.compositeColors(combos, dims, () => '#336699');
    const vals = Object.values(colors) as string[];
    expect(vals.length).toBe(4);
    // 每个色系两员 → 都走 hsl 分级，且没有 NaN
    for (const v of vals) {
      expect(v.startsWith('hsl(')).toBe(true);
      expect(v.includes('NaN')).toBe(false);
    }
    // 明度钳在 24–82
    for (const v of vals) {
      const l = Number(/,(\d+)%\)$/.exec(v)![1]);
      expect(l).toBeGreaterThanOrEqual(24);
      expect(l).toBeLessThanOrEqual(82);
    }
    // 单员色系原样用基色（不做无意义的分级）
    const one = c.compositeColors([[{ dim: 'role', key: 'alpha' }]], ['role'], () => '#336699');
    expect(one['role:alpha']).toBe('#336699');
  });

  it('compositeColors：「其他」与未归属取两档中性色，不占调色板', async () => {
    const c = (await import(CHART)) as Any;
    const token = (t: string) => ({ 'ink-dim': '#111111', 'line-strong': '#222222' } as Record<string, string>)[t] ?? '#336699';
    const colors = c.compositeColors([
      [{ dim: 'world', key: 'qq' }],
      [{ dim: 'world', key: c.FOLD_KEY, keys: ['a', 'b'] }],
      [{ dim: 'world', key: c.UNATTRIBUTED_KEY }],
    ], ['world'], token);
    expect(Object.values(colors)).toEqual(['#336699', '#111111', '#222222']);
  });

  it('compositeColors：「其他」与未归属再按模型拆时，各级的饱和度不高于中性基色', async () => {
    const c = (await import(CHART)) as Any;
    const p = (await import(PALETTE)) as Any;
    const token = (t: string) => ({ 'ink-dim': '#7b7974', 'line-strong': '#5f5e5a' } as Record<string, string>)[t] ?? '#336699';
    const models = [{ dim: 'model', key: 'm1' }, { dim: 'model', key: 'm2' }];
    const fold = { dim: 'world', key: c.FOLD_KEY, keys: ['a', 'b'] };
    const rest = { dim: 'world', key: c.UNATTRIBUTED_KEY };
    const colors = c.compositeColors([fold, rest].flatMap((world) => models.map((model) => [world, model])), ['world', 'model'], token);
    const saturation = (comp: unknown[]) => Number(/^hsl\(\d+,(\d+)%/.exec(colors[c.compId(comp)])![1]);
    for (const model of models) {
      expect(saturation([fold, model])).toBeLessThanOrEqual(Math.round(p.hexToHsl('#7b7974').s));
      expect(saturation([rest, model])).toBeLessThanOrEqual(Math.round(p.hexToHsl('#5f5e5a').s));
    }
  });

  it('themeColor：读 --token；不是合法 hex 就退 --ink-dim；再不行给一个确定的兜底色', async () => {
    const { themeColor } = (await import(LABELS)) as Any;
    const doc = new FakeDoc();
    const win = doc.defaultView as FakeWindow;
    expect(themeColor(doc, 'chart-1')).toBe('#336699');
    // 变量没定义 → 退 ink-dim
    expect(themeColor(doc, 'chart-9')).toBe('#777777');
    // ink-dim 也不是 hex → 兜底必须仍是合法 hex，否则 hexToHsl 会算出 NaN
    win.vars['--ink-dim'] = 'rgb(1,2,3)';
    const fallback = themeColor(doc, 'chart-9');
    expect(/^#[0-9a-f]{6}$/i.test(fallback)).toBe(true);
    // 没有 defaultView（离屏文档）也不炸
    expect(/^#[0-9a-f]{6}$/i.test(themeColor(new FakeDoc(undefined), 'chart-1'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 纯函数：格式化与桶标签
// ---------------------------------------------------------------------------

describe('格式化', () => {
  it('fmtMetric：成本两位小数带币种符号、调用带次、token 走 k/M/B 口径', async () => {
    const c = (await import(CHART)) as Any;
    expect(c.fmtMetric(0.5, 'cost')).toBe('$0.50');
    expect(c.fmtMetric(12.345, 'cost')).toBe('$12.35');
    expect(c.fmtMetric(1.5, 'cost', 'EUR')).toBe('€1.50');
    expect(c.fmtMetric(3.7, 'calls')).toBe('4 次');
    expect(c.fmtMetric(9999, 'tokens')).toBe('9999 tok');
    expect(c.fmtMetric(12345, 'tokens')).toBe('12.3k tok');
    expect(c.fmtMetric(12300000, 'tokens')).toBe('12.3M tok');
    expect(c.fmtMetric(1230000000, 'tokens')).toBe('1.23B tok');
  });

  it('fmtAxis：不带单位；最大刻度不到 100 的成本两位小数，其余走 k/M/B 口径', async () => {
    const c = (await import(CHART)) as Any;
    expect(c.fmtAxis(0.125, 'cost')).toBe('0.13');
    expect(c.fmtAxis(2.5, 'cost')).toBe('2.50');
    expect(c.fmtAxis(24.75, 'cost', 99)).toBe('24.75');
    expect(c.fmtAxis(0, 'cost', 100)).toBe('0');
    expect(c.fmtAxis(25, 'cost', 100)).toBe('25');
    expect(c.fmtAxis(123456.78, 'cost')).toBe('123.5k');
    expect(c.fmtAxis(3.6, 'calls')).toBe('4');
    expect(c.fmtAxis(12300000, 'calls')).toBe('12.3M');
    expect(c.fmtAxis(12345, 'tokens')).toBe('12.3k');
    expect(c.fmtAxis(12300000, 'tokens')).toBe('12.3M');
    expect(c.fmtAxis(1230000000, 'tokens')).toBe('1.23B');
  });

  it('bucketLabel / bucketFull：五种粒度各切各的位置', async () => {
    const c = (await import(CHART)) as Any;
    expect(c.bucketLabel('2026-08-12T14:30', 'minute')).toBe('14:30');
    expect(c.bucketLabel('2026-08-12T14', 'hour')).toBe('14h');
    expect(c.bucketLabel('2026-08-12', 'day')).toBe('08-12');
    expect(c.bucketLabel('2026-08-10', 'week')).toBe('08-10周');
    expect(c.bucketLabel('2026-08', 'month')).toBe('2026-08');

    expect(c.bucketFull('2026-08-12T14:30', 'minute')).toBe('2026-08-12 14:30');
    expect(c.bucketFull('2026-08-12T14', 'hour')).toBe('2026-08-12 14:00');
    expect(c.bucketFull('2026-08-12', 'day')).toBe('2026-08-12');
    expect(c.bucketFull('2026-08-10', 'week')).toBe('2026-08-10 起（周）');
    expect(c.bucketFull('2026-08', 'month')).toBe('2026-08（月）');
  });

  it('uTipHtml：外来文本转义，超过 16 行就"其余从略"', async () => {
    const c = (await import(CHART)) as Any;
    const d = sample();
    const p = { ...d.series[0], bucket: '<img src=x>' };
    const html = c.uTipHtml(d, p, [[]], { '': '#000' }, {
      metric: 'cost', stacked: false, cur: 'USD', unit: 'day', curId: null,
    });
    expect(html).toContain('&lt;img src=x&gt;');
    expect(html).not.toContain('<img src=x>');
    expect(html).toContain('调用 4');

    // 20 个组合、每个都有值 → 只列 16 行
    const many = Array.from({ length: 20 }, (_, i) => [{ dim: 'role', key: 'r' + i }]);
    const bigPoint = {
      bucket: '2026-08-01',
      ...accum({ cost: 20 }),
      byRole: Object.fromEntries(many.map((_, i) => ['r' + i, accum({ cost: 1 })])),
    };
    const big = c.uTipHtml(d, bigPoint, many, {}, {
      metric: 'cost', stacked: true, cur: 'USD', unit: 'day', curId: null,
    });
    expect((big.match(/class="tt-row/g) ?? []).length).toBe(16);
    expect(big).toContain('其余从略');

    // 「其他」一行下面按值降序列出它合并的键，读数为 0 的不列
    const fold = [{ dim: 'role', key: c.FOLD_KEY, keys: ['r1', 'r2', 'r3'] }];
    const foldPoint = { bucket: '2026-08-01', ...accum({ cost: 3 }), byRole: { r1: accum({ cost: 1 }), r2: accum({ cost: 2 }) } };
    const folded = c.uTipHtml(d, foldPoint, [fold], {}, {
      metric: 'cost', stacked: true, cur: 'USD', unit: 'day', curId: null,
    });
    expect(folded).toContain('其他 3 项');
    expect([...folded.matchAll(/tt-sub"><span><\/span><span class="tt-l">([^<]+)/g)].map((m: Any) => m[1])).toEqual(['r2', 'r1']);
  });
});

// ---------------------------------------------------------------------------
// 纯函数：时间范围
// ---------------------------------------------------------------------------

describe('时间范围', () => {
  it('usageQuery：预设档只发 days，由服务端按部署时区取今天；自定义档空的 from/to 不出现在 URL 里', async () => {
    const { usageQuery } = (await import(RANGE)) as Any;
    expect(usageQuery('auto', 7, { from: '2026-01-01', to: '' })).toBe('bucket=auto&days=7');
    expect(usageQuery('auto', 0, { from: '', to: '' })).toBe('bucket=auto');
    expect(usageQuery('day', 0, { from: '2026-01-01', to: '' })).toBe('bucket=day&from=2026-01-01');
  });
});

// ---------------------------------------------------------------------------
// 状态：每次挂载一份
// ---------------------------------------------------------------------------

describe('视图状态', () => {
  it('bucketFits：柱子数超过上限的粒度不可选；范围没填全时只给天及以上', async () => {
    const { bucketFits, rangeDays, MAX_BUCKETS } = (await import('../../src/web/client/features/usage/range.ts')) as Any;
    const span = MAX_BUCKETS / 1440;
    expect(bucketFits('minute', span)).toBe(true);
    expect(bucketFits('minute', span + 1)).toBe(false);
    expect(bucketFits('auto', 10_000)).toBe(true);
    const open = rangeDays(0, { from: '2026-01-01', to: '' });
    expect([bucketFits('hour', open), bucketFits('day', open)]).toEqual([false, true]);
    expect(rangeDays(0, { from: '2026-01-01', to: '2026-01-03' })).toBe(3);
  });

  it('createUsageState 每次给一份新的，改一份不影响另一份（没有模块级单例）', async () => {
    const { createUsageState } = (await import(STATE)) as Any;
    const a = createUsageState();
    const b = createUsageState();
    a.metric = 'tokens';
    a.splitDims.role = true;
    expect(b.metric).toBe('cost');
    expect(b.splitDims.role).toBe(false);
    expect(a.splitDims).not.toBe(b.splitDims);
  });
});

// ---------------------------------------------------------------------------
// tooltip
// ---------------------------------------------------------------------------

describe('tooltip', () => {
  it('建在给的宿主里（不是 document.body），dispose 后节点消失', async () => {
    const { createUsageTip } = (await import(TOOLTIP)) as Any;
    const doc = new FakeDoc();
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const tip = createUsageTip(doc, host);
    expect(host.children.length).toBe(1);
    expect(tip.el.classList.contains('viewport-overlay')).toBe(true);
    expect(doc.body.children.length).toBe(1); // 只有 host 自己
    tip.dispose();
    expect(host.children.length).toBe(0);
  });

  it('同一个 key 不重写正文；hide 顺带清掉高亮', async () => {
    const { createUsageTip } = (await import(TOOLTIP)) as Any;
    const doc = new FakeDoc();
    const host = doc.createElement('div');
    const tip = createUsageTip(doc, host);
    tip.show('<b>a</b>', 'k1');
    expect(tip.el.innerHTML).toBe('<b>a</b>');
    tip.show('<b>b</b>', 'k1'); // 同 key → 不重写
    expect(tip.el.innerHTML).toBe('<b>a</b>');
    tip.show('<b>c</b>', 'k2');
    expect(tip.el.innerHTML).toBe('<b>c</b>');

    const rect = doc.createElement('rect');
    tip.setHi(rect);
    expect(rect.classList.contains('seghi')).toBe(true);
    const other = doc.createElement('rect');
    tip.setHi(other); // 换一个 → 前一个必须先摘
    expect(rect.classList.contains('seghi')).toBe(false);
    expect(other.classList.contains('seghi')).toBe(true);
    tip.hide();
    expect(other.classList.contains('seghi')).toBe(false);
    expect(tip.el.classList.contains('hidden')).toBe(true);
  });

  it('贴到视口右下角时翻到鼠标另一侧，且不越出左上', async () => {
    const { createUsageTip } = (await import(TOOLTIP)) as Any;
    const doc = new FakeDoc();
    const win = doc.defaultView as FakeWindow;
    const tip = createUsageTip(doc, doc.createElement('div'));
    tip.move({ clientX: 10, clientY: 10 });
    expect(tip.el.style.left).toBe('24px');
    tip.move({ clientX: win.innerWidth - 5, clientY: win.innerHeight - 5 });
    expect(Number.parseFloat(tip.el.style.left)).toBeLessThan(win.innerWidth - 5);
    expect(Number.parseFloat(tip.el.style.top)).toBeLessThan(win.innerHeight - 5);
    tip.move({ clientX: -500, clientY: -500 });
    expect(tip.el.style.left).toBe('4px');
    expect(tip.el.style.top).toBe('4px');
  });
});

// ---------------------------------------------------------------------------
// feature 装配
// ---------------------------------------------------------------------------

describe('feature 声明', () => {
  it('用量页声明路由和对应 capability', async () => {
    const usage = ((await import(USAGE)) as Any).usageFeature;
    expect(usage.route).toBe('usage');
    expect(usage.navGroup).toBe('Core');
    expect(usage.needsAny).toEqual(['usage']);
  });

  it('capabilities 里没挂 → featureAvailable 为假，这一页根本不出现在导航里', async () => {
    const { featureAvailable } = (await import(FEATURE)) as Any;
    const usage = ((await import(USAGE)) as Any).usageFeature;
    expect(featureAvailable(usage, {})).toBe(false);
    expect(featureAvailable(usage, { usage: false })).toBe(false);
    expect(featureAvailable(usage, { usage: true })).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Token 活跃度格子图
// ---------------------------------------------------------------------------

describe('活跃度格子图', () => {
  /** 2026-07-01 到 2026-08-31 每天一项，token 数 = 当月的日（1–31）×100。 */
  function daily(): Any {
    const days = [];
    for (let t = Date.parse('2026-07-01'); t <= Date.parse('2026-08-31'); t += 86_400_000) {
      const day = new Date(t).toISOString().slice(0, 10);
      days.push({ day, tokens: Number(day.slice(8)) * 100 });
    }
    return days;
  }
  async function draw(range: { from: string; to: string }, motion: Any): Promise<Any> {
    const { createWebUi } = (await import(UI)) as Any;
    const { renderActivity } = (await import(ACTIVITY)) as Any;
    const doc = new FakeDoc();
    const ui = createWebUi({ memo: fakeMemo(), overlayHost: doc.body, doc, signal: new AbortController().signal });
    const box = doc.createElement('div');
    const tip = { show: vi.fn(), move: vi.fn(), hide: vi.fn() };
    renderActivity({ ui, box, tip }, daily(), range, motion);
    return { box, tip, cells: box.find('ugrid')!.findAll('ucell').filter((c: Any) => c.dataset.day) };
  }
  const col = (c: Any): number => Number(c.style['--i']);

  it('范围内的日子着色，范围之前的淡显；深浅按整张图的最大值分档', async () => {
    const { cells } = await draw({ from: '2026-08-25', to: '2026-08-31' }, null);
    const byDay = new Map(cells.map((c: Any) => [c.dataset.day, c]));
    expect((byDay.get('2026-08-25') as Any).classList.contains('is-dim')).toBe(false);
    expect((byDay.get('2026-08-24') as Any).classList.contains('is-dim')).toBe(true);
    // 3100 是整张图的最大值（07-31 与 08-31）；范围外的 07-31 与范围内的 08-31 同档
    expect((byDay.get('2026-07-31') as Any).dataset.level).toBe('4');
    expect((byDay.get('2026-08-31') as Any).dataset.level).toBe('4');
    expect((byDay.get('2026-08-01') as Any).dataset.level).toBe('1');
  });

  it('首次画出带入场动画；给出上一个范围时不重播入场', async () => {
    expect((await draw({ from: '2026-08-25', to: '2026-08-31' }, 'enter')).box.find('ugrid')!.classList.contains('is-entering')).toBe(true);
    expect((await draw({ from: '2026-08-25', to: '2026-08-31' }, { from: '2026-08-01', to: '2026-08-31' })).box.find('ugrid')!.classList.contains('is-entering')).toBe(false);
  });

  it('换范围时只扫过变化的格子：进入范围的从右往左着色，离开范围的从左往右褪色，扫完清掉延迟', async () => {
    vi.useFakeTimers();
    const wider = await draw({ from: '2026-08-01', to: '2026-08-31' }, { from: '2026-08-25', to: '2026-08-31' });
    const gained = wider.cells.filter((c: Any) => c.style.transitionDelay);
    expect(gained.map((c: Any) => c.dataset.day).sort()).toEqual(
      wider.cells.map((c: Any) => c.dataset.day).filter((d: string) => d >= '2026-08-01' && d < '2026-08-25').sort(),
    );
    expect(gained.every((c: Any) => !c.classList.contains('is-dim'))).toBe(true);
    const rightmost = gained.reduce((a: Any, b: Any) => (col(b) > col(a) ? b : a));
    const leftmost = gained.reduce((a: Any, b: Any) => (col(b) < col(a) ? b : a));
    expect(parseInt(rightmost.style.transitionDelay)).toBe(0);
    expect(parseInt(leftmost.style.transitionDelay)).toBeGreaterThan(0);

    const narrower = await draw({ from: '2026-08-25', to: '2026-08-31' }, { from: '2026-08-01', to: '2026-08-31' });
    const lost = narrower.cells.filter((c: Any) => c.style.transitionDelay);
    expect(lost.every((c: Any) => c.classList.contains('is-dim'))).toBe(true);
    const first = lost.reduce((a: Any, b: Any) => (col(b) < col(a) ? b : a));
    expect(parseInt(first.style.transitionDelay)).toBe(0);

    vi.advanceTimersByTime(1000);
    expect(narrower.cells.filter((c: Any) => c.style.transitionDelay).length).toBe(0);
  });

  it('悬停一天 → tooltip 写日期与当天 token 数；移出格子图即收起', async () => {
    const { box, tip, cells } = await draw({ from: '2026-08-25', to: '2026-08-31' }, null);
    const cell = cells.find((c: Any) => c.dataset.day === '2026-08-30')!;
    cell.closest = (): Any => cell; // 桩里没有选择器匹配；真实 DOM 由 closest('.ucell[data-day]') 找到这一格
    const grid = box.find('ugrid')!;
    grid.dispatchEvent({ type: 'mousemove', target: cell, clientX: 1, clientY: 1 });
    expect(tip.show).toHaveBeenCalledTimes(1);
    expect(tip.show.mock.calls[0][0]).toContain('2026-08-30');
    expect(tip.show.mock.calls[0][0]).toContain(`${(3000).toLocaleString()} token`);
    grid.dispatchEvent({ type: 'mouseleave', target: grid });
    expect(tip.hide).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 用量页挂载
// ---------------------------------------------------------------------------

describe('用量页挂载', () => {
  it('取数只发一次请求，同一份回应带格子图的逐日 token;画出六项读数、构成条、一张柱图、活跃度格子图与分组明细', async () => {
    stubFetch({ '/api/usage': sample() });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    const { ACTIVITY_CONTEXT_DAYS } = (await import(ACTIVITY)) as Any;
    mountUsage(ctx);
    await flush();

    expect(seen.length).toBe(1);
    expect(seen[0]).toContain('bucket=auto');
    expect(seen[0]).toContain(`dailyTokenDays=${ACTIVITY_CONTEXT_DAYS}`);
    expect(root.findTag('h1')!.textContent).toBe('用量与成本');

    expect(root.findAll('stat').length).toBe(6);
    expect(root.textContent).toContain('已知费用小计');
    expect(root.textContent).toContain('$4.00');

    expect(root.findAll('compseg').length).toBe(3);
    expect(root.findAll('compitem').length).toBe(3);

    // 成本、token 与调用次数共用一张图；柱子数 = 桶数，每根由一枚圆角 clipPath 约束外轮廓
    const svgs = root.findAllTag('svg');
    expect(svgs.length).toBe(1);
    expect(svgs[0].findAll('barg').length).toBe(2);
    expect(svgs[0].findAllTag('clipPath').length).toBe(2);
    expect(svgs[0].findAllTag('clipPath')[0].findTag('rect')!.getAttribute('rx')).not.toBe(null);

    // 活跃度格子图：范围内的两天有用量
    const days = root.find('ugrid')!.findAll('ucell').filter((c: Any) => c.dataset.day >= '2026-08-01');
    expect(days.map((c: Any) => [c.dataset.day, c.dataset.level])).toEqual([['2026-08-01', '4'], ['2026-08-02', '2']]);

    // 日期框常驻，显示服务端算出的范围；不再印桶数
    const dates = root.find('udates')!.findAllTag('input');
    expect([dates[0].value, dates[1].value]).toEqual(['2026-08-01', '2026-08-02']);
    expect(root.textContent).not.toContain('桶');
  });

  it('分组明细同一时刻一张表：切换用途 / 模型 / 模型连接 / World 时首列跟着换,World 表末行是未归属', async () => {
    stubFetch({ '/api/usage': sample() });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    const firstCells = (): string[] => root.findAllTag('tbody').flatMap((b: Any) => b.children).map((r: Any) => r.children[0].textContent);

    expect(root.findAllTag('table').length).toBe(1);
    expect(firstCells()).toEqual(['甲 alpha', 'beta']);
    root.findButton('按模型')!.dispatchEvent({ type: 'click' });
    expect(firstCells()).toEqual(['m-big', 'm-small']);
    root.findButton('按模型连接')!.dispatchEvent({ type: 'click' });
    expect(firstCells()).toEqual(['conn-a']);
    root.findButton('按 World')!.dispatchEvent({ type: 'click' });
    expect(firstCells()).toEqual(['qq', '未归属']);
    expect(root.textContent).not.toContain('无数据');
  });

  it('空 series → 读数整排换成占位句，构成条收起，图里铺空态而不是一张空白画布', async () => {
    stubFetch({ '/api/usage': { currency: 'USD', bucket: 'day', from: null, to: null, series: [], totals: null, byRole: [], byModel: [] } });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    expect(root.findAll('stat').length).toBe(0);
    expect(root.find('ukpis')!.findAll('placeholder').length).toBe(1);
    expect(root.find('ucomp')!.hidden).toBe(true);
    expect(root.findAllTag('svg').length).toBe(0);
    expect(root.textContent).toContain('这个范围内没有调用记录');
    expect(root.textContent).toContain('无数据');
  });

  it('取数失败 → 概览位置铺一行失败说明，带服务端措辞', async () => {
    stubFetch({}, '/api/usage');
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    expect(root.textContent).toContain('用量加载失败');
    expect(root.textContent).toContain('炸了');
  });

  it('有调用但成本全为 0 时按下拆分维度，主图画合计柱而不抛错', async () => {
    const d = sample();
    for (const p of d.series) {
      p.cost = 0;
      for (const g of Object.values(p.byRole) as Any[]) g.cost = 0;
      for (const g of Object.values(p.byModel) as Any[]) g.cost = 0;
    }
    stubFetch({ '/api/usage': d });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    expect(() => root.findButton('调用用途')!.dispatchEvent({ type: 'click' })).not.toThrow();
    expect(root.findAllTag('svg')[0].findAll('barg').length).toBe(2);
  });

  it('先发的请求后返回时不覆盖后一次查询的结果', async () => {
    const replies: Array<(body: unknown) => void> = [];
    vi.stubGlobal('fetch', (url: unknown) => {
      seen.push(String(url));
      return new Promise((resolve) => {
        replies.push((body) => resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(body)) }));
      });
    });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    root.findButton('今天')!.dispatchEvent({ type: 'click' });
    const older = { ...sample(), from: '2026-07-01', to: '2026-08-02' };
    const newer = { ...sample(), from: '2026-08-02', to: '2026-08-02' };
    replies[1]!(newer);
    await flush();
    replies[0]!(older);
    await flush();
    const dates = root.find('udates')!.findAllTag('input');
    expect([dates[0].value, dates[1].value]).toEqual(['2026-08-02', '2026-08-02']);
  });

  /** 币种下拉是档案卡里第二个 select，按它第一个选项的名字认出来。 */
  const currencyPicker = (root: Any): Any =>
    root.findAllTag('select').find((s: Any) => s.children.some((o: Any) => o.textContent === '自动币种'))!;

  it('选的币种离开这一页再回来还在：存本机 localStorage，不是每次挂载的局部量', async () => {
    stubFetch({ '/api/usage': { ...sample(), currency: 'CNY', currencies: ['CNY', 'USD'], rates: { CNY: 6.69 } } });
    const { mountUsage } = (await import(USAGE)) as Any;
    const view = new FakeWindow();

    const first = await mkCtx({ usage: true }, view);
    mountUsage(first.ctx);
    await flush();
    currencyPicker(first.root).value = 'CNY';
    currencyPicker(first.root).dispatchEvent({ type: 'change' });
    await flush();
    expect(seen.at(-1)).toContain('currency=CNY');

    // 切走整页卸载，回来是一次新的 mount，共用同一个 window
    first.lifecycle.dispose();
    const second = await mkCtx({ usage: true }, view);
    seen.length = 0;
    mountUsage(second.ctx);
    await flush();
    expect(seen[0]).toContain('currency=CNY');
    expect(currencyPicker(second.root).value).toBe('CNY');
  });

  it('记住的币种服务端不再提供 → 退回自动并忘掉偏好，不留下一个空着的选择框', async () => {
    const view = new FakeWindow();
    // 币种偏好经 createMemo 存在页面的 localStorage 里
    vi.stubGlobal('localStorage', view.localStorage);
    view.localStorage.setItem('cortico.usage.currency', JSON.stringify('CNY'));
    vi.resetModules();
    stubFetch({ '/api/usage': { ...sample(), currency: 'USD', currencies: ['USD'] } });
    const { ctx, root } = await mkCtx({ usage: true }, view);
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();

    expect(JSON.parse(view.localStorage.getItem('cortico.usage.currency')!)).toBe('');
    expect(currencyPicker(root).value).toBe('');
    expect(seen.at(-1)).toContain('currency=');
    expect(seen.at(-1)).not.toContain('currency=CNY');
  });

  it('换算币种旁只读显示汇率与出处', async () => {
    const live = { kind: 'live', feed: 'Feed', site: 'https://feed.example', date: '2026-10-25' };
    stubFetch({ '/api/usage': { ...sample(), currency: 'CNY', currencies: ['USD', 'CNY'], rates: { CNY: 6.689203 }, rateSources: { CNY: live } } });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    const box = root.find('urate')!;
    expect(box.hidden).toBe(false);
    expect(box.findAllTag('input')).toEqual([]);
    expect(box.textContent).toBe('$1 = ¥6.6892Feed 2026-10-25');
  });

  it('汇率来自内置值时写明内置日期', async () => {
    stubFetch({ '/api/usage': { ...sample(), currency: 'CNY', currencies: ['USD', 'CNY'], rates: { CNY: 6.69 }, rateSources: { CNY: { kind: 'builtin', date: '2026-10-10' } } } });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    expect(root.find('ursrc')!.textContent).toBe('内置 2026-10-10');
  });

  it('刷新失败时保留上一次结果，整块标为过期并写明失败原因', async () => {
    stubFetch({ '/api/usage': sample() });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    stubFetch({}, '/api/usage');
    root.findButton('刷新')!.dispatchEvent({ type: 'click' });
    await flush();
    expect(root.findAll('stat').length).toBe(6);
    expect(root.find('u-stale')).not.toBeNull();
    expect(root.find('unotice')!.hidden).toBe(false);
    expect(root.find('unotice')!.textContent).toContain('炸了');
  });

  it('按下拆分维度 → 重画但不重取（数据没变，变的是画法）', async () => {
    stubFetch({ '/api/usage': sample() });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    const before = seen.length;
    expect(root.find('chart-legend')!.children.length).toBe(0);

    const role = root.findButton('调用用途')!;
    role.dispatchEvent({ type: 'click' });
    expect(role.getAttribute('aria-pressed')).toBe('true');
    expect(seen.length).toBe(before);
    expect(root.find('chart-legend')!.children.length).toBeGreaterThan(0);
  });

  it('指标换成调用次数时「类型」和 World 不可拆，换回来恢复', async () => {
    stubFetch({ '/api/usage': sample() });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    const type = root.findButton('类型')!;
    const world = root.findButton('World')!;
    root.findButton('调用次数')!.dispatchEvent({ type: 'click' });
    expect([type.disabled, world.disabled]).toEqual([true, true]);
    root.findButton('成本')!.dispatchEvent({ type: 'click' });
    expect([type.disabled, world.disabled]).toEqual([false, false]);
  });

  it('World 与调用用途互斥、可与模型同选;图例是各 World 加未归属与模型的交叉', async () => {
    stubFetch({ '/api/usage': sample() });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    const [role, world, model] = ['调用用途', 'World', '模型'].map((label) => root.findButton(label)!);
    const pressed = () => [role, world, model].map((b) => b.getAttribute('aria-pressed'));
    role.dispatchEvent({ type: 'click' });
    model.dispatchEvent({ type: 'click' });
    world.dispatchEvent({ type: 'click' });
    expect(pressed()).toEqual(['false', 'true', 'true']);
    expect(root.findAll('leglbl').map((el: Any) => el.textContent)).toEqual(['qq，m-big', '未归属，m-big', '未归属，m-small']);
    role.dispatchEvent({ type: 'click' });
    expect(pressed()).toEqual(['true', 'false', 'true']);
  });

  it('换粒度 / 点刷新 → 各重新取数一次，且 bucket 跟着走', async () => {
    stubFetch({ '/api/usage': sample() });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    seen.length = 0;

    root.findButton('时')!.dispatchEvent({ type: 'click' });
    await flush();
    expect(seen.length).toBe(1);
    expect(seen[0]).toContain('bucket=hour');

    seen.length = 0;
    root.findButton('刷新')!.dispatchEvent({ type: 'click' });
    await flush();
    expect(seen.length).toBe(1);
  });

  it('日期框常驻：切到「自定义」沿用当前范围；改日期即切到自定义档并按新日期取数', async () => {
    stubFetch({ '/api/usage': sample() });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    const [from] = root.find('udates')!.findAllTag('input');

    root.findButton('自定义')!.dispatchEvent({ type: 'click' });
    await flush();
    expect(seen.at(-1)).toContain('from=2026-08-01');
    expect(seen.at(-1)).toContain('to=2026-08-02');

    root.findButton('近 7 天')!.dispatchEvent({ type: 'click' });
    await flush();
    from.value = '2026-07-20';
    from.dispatchEvent({ type: 'change' });
    await flush();
    expect(root.findButton('自定义')!.classList.contains('active')).toBe(true);
    expect(seen.at(-1)).toContain('from=2026-07-20');
  });

  it('自动刷新：勾上才有表，取消即停；离开这一页一根都不剩', async () => {
    vi.useFakeTimers();
    stubFetch({ '/api/usage': sample() });
    const { ctx, root, lifecycle } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();

    const base = vi.getTimerCount();
    const live = root.findAll('check').find((c: Any) => c.textContent.includes('自动刷新'))!;
    const box = live.findTag('input')!;
    box.checked = true;
    box.dispatchEvent({ type: 'change' });
    expect(vi.getTimerCount()).toBe(base + 1);

    // 反复拨动不该攒出第二根表
    box.checked = false;
    box.dispatchEvent({ type: 'change' });
    expect(vi.getTimerCount()).toBe(base);
    box.checked = true;
    box.dispatchEvent({ type: 'change' });
    box.checked = true;
    box.dispatchEvent({ type: 'change' });
    expect(vi.getTimerCount()).toBe(base + 1);

    // 到点会真的重取
    seen.length = 0;
    vi.advanceTimersByTime(15_000);
    await flush();
    expect(seen.length).toBe(1);

    lifecycle.dispose();
    expect(vi.getTimerCount()).toBe(base);
  });

  it('卸载后：尺寸观察者、定时器、tooltip 节点全部归零', async () => {
    vi.useFakeTimers();
    stubFetch({ '/api/usage': sample() });
    const { ctx, root, lifecycle } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();

    expect(FakeResizeObserver.live.length).toBeGreaterThan(0);
    expect(root.find('u-tip')).not.toBeNull();

    // 开着自动刷新再卸载：最坏情况也要归零
    const box = root.findAll('check').find((c: Any) => c.textContent.includes('自动刷新'))!.findTag('input')!;
    box.checked = true;
    box.dispatchEvent({ type: 'change' });

    const base = vi.getTimerCount();
    const chart = root.find('uchart')!;
    lifecycle.dispose();
    expect(FakeResizeObserver.live.length).toBe(0);
    expect(vi.getTimerCount()).toBe(base - 1);
    expect(root.find('u-tip')).toBeNull();

    // 卸载之后再来一次尺寸变化，不该有任何动静（也不该抛）
    seen.length = 0;
    FakeResizeObserver.resize(chart);
    await flush();
    expect(seen.length).toBe(0);
  });

  it('图区改宽经防抖后柱图与格子图各重画一次、不重取；宽度没变不重画', async () => {
    vi.useFakeTimers();
    stubFetch({ '/api/usage': sample() });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    seen.length = 0;

    const chart = root.find('uchart')!;
    const svgMid = root.findAllTag('svg')[0];
    const gridMid = root.find('ugrid');
    chart.clientWidth = 800;
    FakeResizeObserver.resize(chart);
    FakeResizeObserver.resize(chart);
    FakeResizeObserver.resize(chart);
    expect(root.findAllTag('svg')[0]).toBe(svgMid); // 还在防抖窗口里
    vi.advanceTimersByTime(200);
    const svgAfter = root.findAllTag('svg')[0];
    expect(svgAfter).not.toBe(svgMid);
    expect(root.find('ugrid')).not.toBe(gridMid);
    expect(root.find('ugrid')!.classList.contains('is-entering')).toBe(false);
    expect(seen.length).toBe(0);

    FakeResizeObserver.resize(chart); // 宽度没变
    vi.advanceTimersByTime(200);
    expect(root.findAllTag('svg')[0]).toBe(svgAfter);
  });

  it('主题工作室换肤也重画（长期只剩这一条来路，不能只接 legacy 事件）', async () => {
    stubFetch({ '/api/usage': sample() });
    const { ctx, root, doc, lifecycle } = await mkCtx({ usage: true });
    const { getThemeStudio } = (await import(THEME)) as Any;
    getThemeStudio({ doc, save: async (): Promise<void> => {} });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();
    seen.length = 0;

    const studio = getThemeStudio({ doc });
    const before = root.findAllTag('svg')[0];
    studio.setMode('dark');
    expect(root.findAllTag('svg')[0]).not.toBe(before); // 真重画了
    expect(seen.length).toBe(0);                        // 但没重取

    // 卸载后再换肤，这一页不该再有反应
    lifecycle.dispose();
    const after = root.findAllTag('svg')[0];
    studio.setMode('light');
    expect(root.findAllTag('svg')[0]).toBe(after);
  });

  it('纵轴刻度变长时左侧留白跟着加宽，短刻度不加', async () => {
    const { createUsageTip } = (await import(TOOLTIP)) as Any;
    const { renderChart } = (await import(CHART)) as Any;
    const draw = async (cost: number): Promise<{ left: number; longest: number }> => {
      const { ctx, doc, root } = await mkCtx();
      const box = doc.createElement('div'), legend = doc.createElement('div');
      root.append(box, legend);
      const d = sample();
      d.series[0].cost = cost;
      renderChart(
        { doc, ui: ctx.ui, box, legend, tip: createUsageTip(doc, root), color: (value: string) => value },
        d, { metric: 'cost', dims: {} },
      );
      const svg = root.findAllTag('svg')[0]!;
      return {
        left: Number(svg.findAll('axis')[0]!.getAttribute('x1')),
        longest: Math.max(...svg.findAll('vlabel').map((label: Any) => label.textContent.length)),
      };
    };
    const short = await draw(4);
    const long = await draw(1234567);
    const longer = await draw(621150000);
    expect(long.left).toBeGreaterThan(short.left);
    expect(longer.left - long.left).toBeGreaterThanOrEqual((longer.longest - long.longest) * 7);
  });

  it('鼠标压在色块上 → tooltip 出正文并高亮该块；移出图即收起', async () => {
    stubFetch({ '/api/usage': sample() });
    const { ctx, root } = await mkCtx({ usage: true });
    const { mountUsage } = (await import(USAGE)) as Any;
    mountUsage(ctx);
    await flush();

    const svg = root.findAllTag('svg')[0];
    const seg = svg.findAll('bseg')[0];
    seg.dispatchEvent({ type: 'mousemove', target: seg, clientX: 100, clientY: 100 });
    const tip = root.find('u-tip')!;
    expect(tip.classList.contains('hidden')).toBe(false);
    expect(tip.innerHTML).toContain('2026-08-01');

    svg.dispatchEvent({ type: 'mouseleave', target: svg });
    expect(tip.classList.contains('hidden')).toBe(true);
    expect(svg.findAll('seghi').length).toBe(0);
  });
});
