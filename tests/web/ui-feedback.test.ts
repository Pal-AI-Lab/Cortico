// @vitest-environment jsdom
/** What floats beside a control, how a failure is said, and a wheel turned over a floating box. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contentEdges } from '../../src/web/client/ui/content-edges.ts';
import { placeNear } from '../../src/web/client/ui/popover.ts';
import { problemPopover, readFeedback, wheelInto } from '../../src/web/client/ui/problem.ts';
import { readable } from '../../src/web/client/ui/readable.ts';

type Any = any;
const lives: AbortController[] = [];
const life = (): AbortSignal => { const c = new AbortController(); lives.push(c); return c.signal; };
afterEach(() => { for (const c of lives.splice(0)) c.abort(); document.body.replaceChildren(); });

/** An element at a fixed place on screen, inside `parent`. */
function at(left: number, width: number, cls = '', parent: HTMLElement = document.body): HTMLElement {
  const el = document.createElement('div');
  el.className = cls;
  el.getBoundingClientRect = () => (<Any>{ left, width, right: left + width, top: 50, bottom: 70, height: 20 });
  parent.append(el);
  return el;
}
/** A page 600px wide with its content between 230 and 770. */
function page() {
  const area = at(200, 600, 'featureslot');
  area.style.setProperty('--page-gutter', '20px');
  area.style.setProperty('--content-width', '1120px');
  return area;
}
const sides = (box: HTMLElement): Any => [parseFloat(box.style.left), parseFloat(box.style.left) + box.getBoundingClientRect().width];

it('keeps a box between the sides of the content, whichever way it lines up', () => {
  const area = page();
  for (const align of ['start', 'center', 'end'] as const) {
    for (const left of [230, 740]) {
      const box = at(0, 200);
      placeNear(box, at(left, 30, '', area), { align });
      expect(sides(box)[0]).toBeGreaterThanOrEqual(230);
      expect(sides(box)[1]).toBeLessThanOrEqual(770);
    }
  }
});

it('centres the content of a page wider than it', () => {
  const area = page();
  area.style.setProperty('--content-width', '400px');
  expect(contentEdges(at(300, 30, '', area))).toEqual({ left: 300, right: 700 });
});

it('puts a box meant for the right below a control with no room for it there', () => {
  const area = page(), box = at(0, 200);
  expect(placeNear(box, at(300, 30, '', area), { side: 'right' })).toBe('right');
  expect(placeNear(box, at(700, 30, '', area), { side: 'right' })).toBe('below');
  expect(sides(box)[1]).toBeLessThanOrEqual(770);
});

it('lets a box wider than the content, and one of a control outside it, use the window', () => {
  const wide = at(0, 700);
  placeNear(wide, at(230, 30, '', page()));
  expect(sides(wide)[0]).toBe(230);
  const rail = at(0, 100);
  placeNear(rail, at(10, 40), { side: 'right' });
  expect(sides(rail)[0]).toBeLessThan(200);
});


describe('something a page reads', () => {
  it('says why the first reading failed with a button that reads again, and clears both once it was read', async () => {
    const body = document.createElement('div'); body.textContent = 'loading';
    let down = true;
    const reading = readFeedback(document, { signal: life(), body, words: (why) => `list: ${why}`, retry: async () => { if (down) reading.failed(new Error('列表坏了')); else reading.ok(); } });
    expect(reading.failed(new Error('列表坏了'))).toBe(true);
    expect(body.textContent).toBe('');
    expect(reading.el.textContent).toContain('列表坏了');
    const retry = reading.el.querySelector('button')!;
    retry.click();
    await vi.waitFor(() => expect(retry.disabled).toBe(false));
    expect(reading.el.querySelector('button')).toBe(retry);
    down = false; retry.click();
    await vi.waitFor(() => expect(reading.el.childElementCount).toBe(0));
  });

  it('keeps what was read before when a later reading fails, and says nothing of a request the page left behind', () => {
    const body = document.createElement('div'); body.textContent = 'rows';
    const reading = readFeedback(document, { signal: life(), body, retry: async () => {} });
    reading.ok();
    expect(reading.failed(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(false);
    expect(reading.el.childElementCount).toBe(0);
    reading.failed(new Error('坏了'));
    expect(body.textContent).toBe('rows');
  });
});

describe('an outcome beside its control', () => {
  it('moves to the control that took the old one\'s place, and goes when there is none', async () => {
    const popup = problemPopover(document, life());
    const add = () => { const b = document.createElement('button'); b.className = 'now'; document.body.append(b); return b; };
    let button = add();
    popup.show(() => document.querySelector('.now'), '没有保存');
    button.remove(); button = add();
    await new Promise((resolve) => setTimeout(resolve));
    expect(popup.open).toBe(true);
    button.remove();
    await new Promise((resolve) => setTimeout(resolve));
    expect(popup.open).toBe(false);
  });

  it('takes Escape for itself, so the dialog under it stays', () => {
    const popup = problemPopover(document, life());
    const button = document.createElement('button'); document.body.append(button);
    popup.show(button, '没有保存');
    const key = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    document.body.dispatchEvent(key);
    expect([popup.open, key.defaultPrevented]).toEqual([false, true]);
  });
});

it('puts words before a message a program wrote for itself, and leaves a written one alone', () => {
  expect(readable('磁盘已满')).toBe('磁盘已满');
  expect(readable('ENOSPC: no space left')).toMatch(/.+ENOSPC: no space left$/);
});

describe('a wheel turned over a box on top of a scroller', () => {
  const win: Any = window;
  afterEach(() => vi.unstubAllGlobals());

  function scroller() {
    const el: Any = document.createElement('div'); document.body.append(el);
    let top = 0;
    Object.defineProperty(el, 'scrollHeight', { value: 2000 });
    Object.defineProperty(el, 'clientHeight', { value: 400 });
    Object.defineProperty(el, 'scrollTop', { get: () => top, set: (v: number) => { top = v; } });
    const wheel = (deltaY: number, more = {}) => { const e = new win.WheelEvent('wheel', { deltaY, cancelable: true, ...more }); wheelInto(el, e); return e; };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
    return { el, wheel, settle };
  }

  it('glides rather than jumping, and goes as far as the steps add up to', async () => {
    const { el, wheel, settle } = scroller();
    wheel(100);
    expect(el.scrollTop).toBe(0);
    wheel(100);
    wheel(100);
    await settle();
    expect(el.scrollTop).toBe(300);
  });

  it('moves at once by a step smaller than a wheel notch, also while a glide is under way', async () => {
    const { el, wheel, settle } = scroller();
    // a touchpad: a few pixels every frame
    for (let i = 0; i < 40; i++) wheel(4);
    expect(el.scrollTop).toBe(160);
    wheel(100);
    wheel(4);
    expect(el.scrollTop).toBe(164);
    await settle();
    expect(el.scrollTop).toBe(264);
  });

  it('never moves back first when the frame began before the wheel arrived', () => {
    const { el, wheel } = scroller();
    el.scrollTop = 500;
    const frames: Any[] = [];
    vi.stubGlobal('requestAnimationFrame', (step: Any) => { frames.push(step); return frames.length; });
    const arrived = win.performance.now();
    wheel(100);
    frames.shift()!(arrived - 1.5);
    expect(el.scrollTop).toBeGreaterThanOrEqual(500);
  });

  it('stops at the ends', async () => {
    const { el, wheel, settle } = scroller();
    for (let i = 0; i < 30; i++) wheel(100);
    await settle();
    expect(el.scrollTop).toBe(1600);
    wheel(-5000);
    await settle();
    expect(el.scrollTop).toBe(0);
  });

  it('stops gliding when the scroller is moved some other way meanwhile', async () => {
    const { el, wheel, settle } = scroller();
    for (let i = 0; i < 5; i++) wheel(100);
    await vi.waitFor(() => expect(el.scrollTop).toBeGreaterThan(1), { interval: 1 });
    // the scrollbar dragged back to the top
    el.scrollTop = 0;
    await settle();
    expect(el.scrollTop).toBe(0);
    // the next turn starts from there
    wheel(100);
    await settle();
    expect(el.scrollTop).toBe(100);
  });

  it('leaves Ctrl with the wheel and a sideways wheel to the browser', () => {
    const { wheel } = scroller();
    expect(wheel(100, { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(wheel(0, { deltaX: 100 }).defaultPrevented).toBe(false);
    expect(wheel(100).defaultPrevented).toBe(true);
  });
});
