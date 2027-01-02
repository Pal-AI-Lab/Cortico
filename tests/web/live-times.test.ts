// @vitest-environment jsdom
/** Times in the console's timeline: between items, beside one on hover, and going to one. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Lifecycle } from '../../src/web/client/core/lifecycle.ts';
import { createTimeline, type TimelineView } from '../../src/web/client/features/live/timeline.ts';
import { createWebUi } from '../../src/web/client/ui/index.ts';
import { dividerLabel, fullTime } from '../../src/web/client/ui/item-times.ts';

type Any = any;

let life: Lifecycle;
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { life.dispose(); document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllGlobals(); });
function mount(): TimelineView {
  life = new Lifecycle((error: unknown) => { throw error; });
  const ui = createWebUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_: Any, fallback: Any) => fallback, set() {} } } as Any);
  const timeline = createTimeline({ ui, lifecycle: life, signal: life.signal });
  document.body.append(timeline.el);
  return timeline;
}

const local = (d: number, h: number, m: number, s = 0) => new Date(2026, 5, d, h, m, s).getTime();
/** Recorded in another timezone than this computer's. */
const at = (ms: number) => new Date(ms + 14 * 3_600_000).toISOString().replace('Z', '+14:00');
const user = (ms: number | null, text: string): Any => ({ version: 2, item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }, context: ms === null ? {} : { ts: at(ms) } });
const said = (ms: number, responseId: string, text: string): Any => ({ version: 2, item: { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text, annotations: [] }] }, context: { ts: at(ms), responseId } });
const called = (ms: number, responseId: string, id: string): Any => ({ version: 2, item: { type: 'function_call', call_id: id, name: 'look', arguments: '{}' }, context: { ts: at(ms), responseId } });
const answered = (ms: number, id: string): Any => ({ version: 2, item: { type: 'function_call_output', call_id: id, output: 'seen' }, context: { ts: at(ms) } });
const one = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector(selector) as T;
const rows = () => [...one('.tlinner').children].map((el) => (el.matches('.time-divider') ? `| ${el.textContent}` : el.matches('.usergrp') ? 'user' : 'turn'));

it('times go between items five minutes apart, splitting a turn, but not before a result that fills its call; items without a time have none', () => {
  const timeline = mount();
  timeline.rebuild([user(local(1, 10, 0), 'a'), called(local(1, 10, 1), 'r', 'c'), answered(local(1, 10, 9), 'c'), said(local(1, 10, 15), 'r', 'b'), user(null, 'c')]);
  const label = (h: number, m: number) => `| ${dividerLabel(local(1, h, m))}`;
  expect(rows()).toEqual([label(10, 0), 'user', 'turn', label(10, 15), 'turn', 'user']);
  timeline.append(said(local(1, 10, 21), 's', 'live'), 5, true);
  expect(rows().slice(-2)).toEqual([label(10, 21), 'turn']);
  expect([...document.querySelectorAll('.ordinal')].map((el) => el.textContent)).toEqual(['#0', '#1', '#3', '#4', '#5']);
  expect(document.querySelector('.tlinner [title]')).toBeNull();
  expect(one('.toolresult').getAttribute('data-time')).toBe(fullTime(local(1, 10, 9)));
  expect(one<HTMLImageElement>('.avatar-image').draggable).toBe(false);
});

it('an item shows its time once the pointer has rested on it', () => {
  vi.useFakeTimers();
  const timeline = mount();
  timeline.rebuild([user(local(1, 10, 0, 7), 'a')]);
  const block = one('.world');
  block.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  vi.advanceTimersByTime(900);
  expect(block.querySelector('.item-time')).toBeNull();
  vi.advanceTimersByTime(200);
  expect(one('.world > .item-time').textContent).toBe('2026-06-01 10:00:07');
  expect(block.classList.contains('show-time')).toBe(true);
  one('.tlinner').dispatchEvent(new MouseEvent('pointerleave'));
  expect(block.classList.contains('show-time')).toBe(false);
});

it('the clock offers the days there are items on and goes to the first item at the time picked', () => {
  const timeline = mount();
  document.body.append(timeline.clock);
  expect(timeline.clock.disabled).toBe(true);
  timeline.rebuild([user(null, 'x')]);
  expect(timeline.clock.disabled).toBe(true);
  timeline.rebuild([user(local(1, 10, 0), 'a'), user(local(3, 9, 0), 'b'), user(local(3, 12, 0), 'c')]);
  expect(timeline.clock.disabled).toBe(false);
  document.querySelectorAll('.usergrp').forEach((el, i) => { el.getBoundingClientRect = () => new DOMRect(0, 1000 * (i + 1), 100, 40); });
  // jsdom lays nothing out, and a calendar beside a button with no width closes
  Object.defineProperty(timeline.clock, 'offsetWidth', { value: 28 });
  // the month the items are in
  one('.world').getBoundingClientRect = () => new DOMRect(0, 1000, 100, 40);
  const scroll = one('.tlscroll');
  timeline.clock.click();
  const day = (d: number) => one(`[data-day="2026-06-0${d}"]`);
  expect([1, 2, 3].map((d) => day(d).getAttribute('aria-disabled'))).toEqual(['false', 'true', 'false']);
  // an item that comes while it is open makes its day one to pick
  timeline.append(user(local(4, 8, 0), 'd'), 3, true);
  expect(day(4).getAttribute('aria-disabled')).toBe('false');
  scroll.scrollTop = 0;
  day(3).click();
  expect(scroll.scrollTop).toBe(2000 - 48);
  const time = one<HTMLInputElement>('.calendar-time input');
  scroll.scrollTop = 0;
  time.value = '11:30';
  time.dispatchEvent(new Event('blur'));
  expect(scroll.scrollTop).toBe(3000 - 48);
});
