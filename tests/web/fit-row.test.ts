// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pageTabs } from '../../src/web/client/ui/page-tabs.ts';
const { atWidth, fitRow } = (await import('../../src/web/client/ui/fit-row.ts')) as Any;

type Any = any;

let life: AbortController, observers: Set<Any>, width: number;
const resized = () => { for (const callback of observers) callback([]); };
beforeEach(() => {
  life = new AbortController();
  observers = new Set();
  vi.stubGlobal('ResizeObserver', class {
    callback: Any;
    constructor(callback: Any) { this.callback = callback; observers.add(callback); }
    observe() {}
    disconnect() { observers.delete(this.callback); }
  });
});
afterEach(() => { life.abort(); document.body.replaceChildren(); vi.unstubAllGlobals(); });

/** A row of 300px of parts that each step makes 100px narrower. */
function row() {
  const el = document.createElement('div'), part = document.createElement('span');
  el.append(part);
  document.body.append(el);
  Object.defineProperty(el, 'clientWidth', { get: () => width });
  Object.defineProperty(part, 'offsetWidth', { get: () => 300 - 100 * Number(el.dataset.fit) });
  return el;
}

it('takes as few steps as the row needs, gives them back with room, and stops at the last one', () => {
  const el = row(), settled = vi.fn();
  fitRow(el, life.signal, { steps: 2, parts: 'span', settled });
  expect(el.dataset.fit).toBe('0');
  for (const [room, step] of [[320, '0'], [220, '1'], [120, '2'], [40, '2'], [220, '1'], [320, '0']] as Array<[number, string]>) {
    width = room; resized();
    expect(el.dataset.fit, `${room}px`).toBe(step);
  }
  expect(settled).toHaveBeenCalled();
  width = 0; resized();
  expect(el.dataset.fit).toBe('0');
  life.abort();
  expect(observers.size).toBe(0);
});

it('fits again when its content was replaced', () => {
  const el = row();
  width = 220;
  let steps = 0;
  const refit = fitRow(el, life.signal, { steps: () => steps, parts: 'span' });
  refit();
  expect(el.dataset.fit).toBe('0');
  steps = 2;
  refit();
  expect(el.dataset.fit).toBe('1');
});

it('tells only of crossings, measured inside the padding', () => {
  const el = document.createElement('div');
  el.style.padding = '0 20px';
  document.body.append(el);
  Object.defineProperty(el, 'clientWidth', { get: () => width });
  const change = vi.fn();
  width = 800;
  const narrow = atWidth(el, life.signal, 760, change);
  resized();
  expect([narrow(), change.mock.calls]).toEqual([true, []]);
  width = 801; resized();
  expect([narrow(), change.mock.calls]).toEqual([false, [[false, false]]]);
  width = 0; resized();
  expect(narrow()).toBe(false);
  width = 700; resized(); resized();
  expect(change.mock.calls).toEqual([[false, false], [true, false]]);
});

it('tells an element built while hidden that it is narrow, as its first width', () => {
  const el = document.createElement('div');
  document.body.append(el);
  Object.defineProperty(el, 'clientWidth', { get: () => width });
  const change = vi.fn();
  width = 0;
  atWidth(el, life.signal, 760, change);
  resized();
  expect(change).not.toHaveBeenCalled();
  width = 600; resized();
  expect(change.mock.calls).toEqual([[true, true]]);
});

it('wraps a tab bar only at its last step', () => {
  const tabs = pageTabs(document, life.signal, [{ value: 'a', label: 'A' }], { value: 'a' });
  const action = document.createElement('button');
  tabs.el.append(action);
  document.body.append(tabs.el);
  Object.defineProperty(tabs.el, 'clientWidth', { get: () => width });
  Object.defineProperty(action, 'offsetWidth', { get: () => (tabs.el.dataset.fit === '0' ? 200 : 100) });
  tabs.giveWay(2, 'button');
  for (const [room, step] of [[240, '0'], [150, '1'], [50, 'wrap']] as Array<[number, string]>) {
    width = room; resized();
    expect(tabs.el.dataset.fit, `${room}px`).toBe(step);
  }
});
