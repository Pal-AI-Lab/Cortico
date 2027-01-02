// @vitest-environment jsdom
/** The WebUI's motion helpers and motion level. jsdom lays nothing out and animates nothing, so both are stubbed. */
import { afterEach, describe, expect, it, vi } from 'vitest';
const { fold, measureReflow, motionTiming, steadiest } = (await import('../../src/web/client/core/motion.ts')) as Any;
const { motionChoice, motionLevel, setMotionChoice, watchMotion } = (await import('../../src/web/client/core/motion-level.ts')) as Any;
const { mountScrollbarHover } = (await import('../../src/web/client/ui/scrollbars.ts')) as Any;

type Any = any;
/** 查询结果按 Any 用:测试里节点必在,缺了就让断言或调用直接失败。 */
const $ = (sel: string, from: ParentNode = document): Any => from.querySelector(sel);

const tops = new Map();
const rect = (top: Any) => ({ top, bottom: top + 40, left: 0, right: 100, width: 100, height: 40 });
let played: Any[] = [];
function item(key: Any, top: Any) {
  const el = document.createElement('div'); el.className = 'item'; el.dataset.key = key; tops.set(el, top);
  return el;
}
function stubLayout() {
  vi.spyOn(HTMLElement.prototype as Any, 'getBoundingClientRect').mockImplementation(function (this: Any) { return tops.has(this) ? rect(tops.get(this)) : rect(0); });
  (HTMLElement.prototype as Any).animate = function (frames: Any, options: Any) { const animation = { id: options?.id ?? '', frames, options, finished: new Promise(() => {}), cancel() {} }; played.push([this, animation]); return animation; };
  HTMLElement.prototype.getAnimations = () => [];
}
afterEach(() => { vi.restoreAllMocks(); delete (HTMLElement.prototype as Any).animate; delete (HTMLElement.prototype as Any).getAnimations; tops.clear(); played = []; document.body.replaceChildren(); });

describe('measureReflow', () => {
  it('lets what went leave sideways first, then slides the rest into the gap and new items in', () => {
    stubLayout();
    const list = document.createElement('div'); document.body.append(list);
    const a = item('a', 0), b = item('b', 50), c = item('c', 100);
    list.append(a, b, c);
    const reflow = measureReflow(list, '.item', (el: Any) => el.dataset.key);
    b.remove(); tops.set(c, 50);
    const d = item('d', 100); list.append(d);
    reflow.play();
    const of = (el: Any) => played.find(([target]) => target === el)?.[1];
    expect(of(a)).toBeUndefined();
    const ghost = $('.motion-ghost', list);
    expect(ghost.dataset.key).toBeUndefined();
    expect(ghost.inert).toBe(true);
    expect(ghost.style.top).toBe('50px');
    expect(of(ghost).frames[1]).toMatchObject({ opacity: 0, transform: 'translateX(24px)' });
    // The rest wait in place until what went has left; new items take their final places, so they
    // wait until the rest have (nearly) arrived.
    expect(of(c).frames[0]).toEqual({ transform: 'translate(0px, 50px)' });
    expect(of(c).options).toMatchObject({ delay: 150, fill: 'backwards' });
    expect(of(d).frames[0]).toMatchObject({ opacity: 0, transform: 'translateX(-24px)' });
    expect(of(d).options.delay).toBeGreaterThan(130 + 140);
  });
  it('lets items that change places leave and arrive instead of sliding through the others', () => {
    stubLayout();
    const list = document.createElement('div'); document.body.append(list);
    const a = item('a', 0), b = item('b', 50), c = item('c', 100);
    list.append(a, b, c);
    const reflow = measureReflow(list, '.item', (el: Any) => el.dataset.key);
    list.prepend(c); tops.set(c, 0); tops.set(a, 50); tops.set(b, 100);
    reflow.play();
    const of = (el: Any) => played.find(([target]) => target === el)?.[1];
    expect(of(a).frames[0]).toEqual({ transform: 'translate(0px, -50px)' });
    expect(of(b).frames[0]).toEqual({ transform: 'translate(0px, -50px)' });
    expect(of(c).frames[0]).toMatchObject({ opacity: 0 });
    expect($('.motion-ghost', list).style.top).toBe('100px');
  });
  it('finds the longest increasing run', () => {
    expect(steadiest([2, 0, 1])).toEqual([0, 1]);
    expect(steadiest([0, 1, 2])).toEqual([0, 1, 2]);
    expect(steadiest([3, 1, 2, 0, 4])).toEqual([1, 2, 4]);
    expect(steadiest([])).toEqual([]);
  });
  it('does nothing for a first render or with reduced motion', () => {
    stubLayout();
    const list = document.createElement('div'); document.body.append(list);
    measureReflow(list, '.item', (el: Any) => el.dataset.key).play();
    list.append(item('a', 0));
    measureReflow(list, '.item', (el: Any) => el.dataset.key).play();
    expect(played).toEqual([]);
    (window as Any).matchMedia = () => ({ matches: true });
    const reflow = measureReflow(list, '.item', (el: Any) => el.dataset.key);
    list.firstElementChild!.remove(); reflow.play();
    expect($('.motion-ghost', list)).toBeNull();
    delete (window as Any).matchMedia;
  });
});

describe('fold', () => {
  it('carries on from the size it had reached when it is turned round halfway', () => {
    stubLayout();
    const list = item('list', 0); document.body.append(list);
    let height = '40px', opacity = '1';
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => (<Any>{ opacity, transform: 'none', display: 'block', marginBottom: '0px', getPropertyValue: (name: string) => (name === 'height' ? height : /^--/.test(name) ? '' : '0px') }));
    fold(list, false); height = '17px'; opacity = '0.5';
    fold(list, true);
    expect(played.at(-1)[1].frames[0]).toMatchObject({ height: '17px', opacity: '0.5' });
  });
});

describe('motion level', () => {
  /** A window whose system setting the test flips, firing `change` as the browser does. */
  function windowWithSystem(reduce: boolean, stored: string | null = null) {
    const listeners: (() => void)[] = [], kept = new Map<string, string>(stored ? [['cortico.webui.motion', stored]] : []);
    const win: Any = {
      document: { documentElement: { dataset: {} } },
      localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) },
      matchMedia: () => ({ get matches() { return reduce; }, addEventListener: (_: string, fn: () => void) => listeners.push(fn) }),
    };
    return { win, kept, root: win.document.documentElement.dataset, flip(next: boolean) { reduce = next; for (const fn of listeners) fn(); } };
  }

  it('follows the system by default, as it changes', () => {
    const { win, root, flip } = windowWithSystem(false);
    watchMotion(win);
    expect(root.motion).toBe('high');
    flip(true);
    expect(root.motion).toBe('low');
  });

  it('takes the kept choice over the system, and keeps a new one', () => {
    const { win, kept, root, flip } = windowWithSystem(true, 'medium');
    watchMotion(win);
    expect([root.motion, motionChoice(win)]).toEqual(['medium', 'medium']);
    flip(false);
    expect(root.motion).toBe('medium');
    setMotionChoice(win, 'loud');
    expect([motionLevel(win), [...kept.values()]]).toEqual(['high', ['system']]);
  });

  it('jumps and fades instead of sliding at medium', () => {
    stubLayout();
    const list = document.createElement('div'); document.body.append(list);
    const a = item('a', 0), b = item('b', 50); list.append(a, b);
    setMotionChoice(window, 'medium');
    const reflow = measureReflow(list, '.item', (el: Any) => el.dataset.key);
    a.remove(); tops.set(b, 0); reflow.play();
    setMotionChoice(window, 'system');
    expect(played.map(([el, animation]: Any) => [el.className, animation.frames.at(-1).transform])).toEqual([['item motion-ghost', 'none']]);
  });

  it('reads durations from the stylesheet and falls back without one', () => {
    expect(motionTiming(document.body, 'slow')).toMatchObject({ duration: 280 });
    document.documentElement.style.setProperty('--motion-slow', '.12s');
    expect(motionTiming(document.body, 'slow')).toMatchObject({ duration: 120 });
    document.documentElement.style.removeProperty('--motion-slow');
  });
});

describe('scrollbars', () => {
  it('marks every scrolling area under the pointer that shows a bar, and only while it is there', () => {
    const life = new AbortController();
    mountScrollbarHover(document, life.signal);
    const box = (parent: HTMLElement, overflowing = true, width = '') => {
      const el = document.createElement('div');
      el.style.overflowY = 'auto'; (el.style as Any).scrollbarWidth = width;
      Object.defineProperty(el, 'scrollHeight', { value: overflowing ? 500 : 100 }); Object.defineProperty(el, 'clientHeight', { value: 100 });
      parent.append(el); return el;
    };
    const left = box(document.body), right = box(document.body), code = box(left), gallery = box(left, true, 'none'), short = box(right, false);
    const marked = () => [left, code, gallery, right, short].map((el) => el.hasAttribute('data-scroll-hover'));
    const over = (el: Element) => el.dispatchEvent(new Event('pointerover', { bubbles: true }));
    over(code); expect(marked()).toEqual([true, true, false, false, false]);
    over(gallery); expect(marked()).toEqual([true, false, false, false, false]);
    over(short); expect(marked()).toEqual([false, false, false, true, false]);
    document.documentElement.dispatchEvent(new Event('pointerleave'));
    expect(marked()).not.toContain(true);
    life.abort();
  });
});
