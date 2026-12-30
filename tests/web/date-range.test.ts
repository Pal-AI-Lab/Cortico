// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const { dateRange } = (await import('../../src/web/client/ui/date-range.ts')) as Any;
const { S } = (await import('../../src/web/client/ui/strings.ts')) as Any;

type Any = any;

let life: AbortController, range: Any, changed: Any[], width: number;
beforeEach(() => {
  width = 200;
  life = new AbortController();
  changed = [];
  range = dateRange(document, life.signal, { labels: { from: 'From', to: 'To' }, today: () => '2026-03-20', onChange: () => changed.push([range.from(), range.to()]) });
  Object.defineProperty(range.el, 'offsetWidth', { get: () => width });
  document.body.append(range.el);
  range.setValue('2026-02-10', '2026-03-05');
});
afterEach(() => { life.abort(); document.body.replaceChildren(); vi.restoreAllMocks(); });

const [FROM, TO] = [0, 1];
const open = (end: number): void => range.el.querySelectorAll('button')[end].click();
const calendar = (): Any => document.querySelector('.calendar');
const cell = (day: string): Any => calendar().querySelector(`[data-day="${day}"]`);
const banded = () => [...calendar().querySelectorAll('.is-in')].map((el: Any) => el.dataset.day);
const step = (name: string): Any => calendar().querySelector(`[aria-label="${name}"]`);
const key = (name: string, init = {}): Any => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));

it('goes on from the start to the end, applying each day as it is picked', () => {
  open(FROM);
  expect(document.activeElement).toBe(cell('2026-02-10'));
  cell('2026-02-12').click();
  expect(changed).toEqual([['2026-02-12', '2026-03-05']]);
  // the end's month, with the range up to it
  expect(banded()).toEqual(['01', '02', '03', '04', '05'].map((day) => `2026-03-${day}`));
  cell('2026-03-08').click();
  expect(changed.at(-1)).toEqual(['2026-02-12', '2026-03-08']);
  expect(calendar()).toBeNull();
  expect(document.activeElement).toBe(range.el.querySelectorAll('button')[TO]);
});

it('takes a start after the end as a range of that day', () => {
  open(FROM);
  step(S.nextMonth).click();
  cell('2026-03-10').click();
  expect(changed).toEqual([['2026-03-10', '2026-03-10']]);
});

it('offers no day after today, nor an end before the start', () => {
  range.setValue('2026-03-03', '2026-03-05');
  open(TO);
  expect(step(S.nextMonth).disabled && step(S.prevMonth).disabled).toBe(true);
  for (const day of ['2026-03-02', '2026-03-21']) {
    expect(cell(day).getAttribute('aria-disabled')).toBe('true');
    cell(day).click();
  }
  expect(changed).toEqual([]);
  cell('2026-03-20').click();
  expect(changed).toEqual([['2026-03-03', '2026-03-20']]);
});

it('reaches back to the first record, and says so on the button', () => {
  open(FROM);
  [...calendar().querySelectorAll('button')].find((el: Any) => el.textContent === S.earliest).click();
  expect(changed).toEqual([['', '2026-03-05']]);
  expect(range.el.textContent).toContain(S.earliest);
});

it('moves by day, week and month with the keys, holding to the days there are', () => {
  open(FROM);
  key('ArrowRight'); key('ArrowDown');
  expect(document.activeElement).toBe(cell('2026-02-18'));
  key('PageUp');
  expect(document.activeElement).toBe(cell('2026-01-18'));
  key('PageDown', { shiftKey: true });
  expect(document.activeElement).toBe(cell('2026-03-20'));
  cell('2026-03-20').focus();
  key('ArrowRight');
  expect(document.activeElement).toBe(cell('2026-03-20'));
});

it('keeps to the last day of a shorter month', () => {
  range.setValue('2026-01-31', '2026-03-05');
  open(FROM);
  key('PageDown');
  expect(document.activeElement).toBe(cell('2026-02-28'));
});

it('reaches a month of another year through the months, where Escape only goes back to the days', () => {
  open(FROM);
  const title = calendar().querySelector('.calendar-title');
  const month = (at: string): Any => calendar().querySelector(`[data-month="${at}"]`);
  title.click();
  expect(document.activeElement).toBe(month('2026-02'));
  // nothing past this month
  expect([month('2026-04').getAttribute('aria-disabled'), step(S.nextYear).disabled]).toEqual(['true', true]);
  month('2026-04').click();
  expect(month('2026-04')).not.toBeNull();
  key('Escape');
  expect(document.activeElement).toBe(cell('2026-02-10'));
  title.click();
  step(S.prevYear).click();
  month('2025-11').click();
  expect(document.activeElement).toBe(cell('2025-11-10'));
  expect(changed).toEqual([]);
  title.click();
  key('ArrowDown'); key('PageDown'); key('PageDown');
  expect(document.activeElement).toBe(month('2026-03'));
});

it('offers no month before the start for the end', () => {
  open(TO);
  calendar().querySelector('.calendar-title').click();
  expect(calendar().querySelector('[data-month="2026-01"]').getAttribute('aria-disabled')).toBe('true');
  expect(step(S.prevYear).disabled).toBe(true);
});

it('names no start until a range is known', () => {
  range.setValue('', '');
  expect(range.el.textContent).not.toContain(S.earliest);
  range.setValue('', '2026-03-05');
  expect(range.el.textContent).toContain(S.earliest);
});

it('stays open while the page moves under it, unless its dates are gone', () => {
  open(FROM);
  document.body.dispatchEvent(new Event('scroll'));
  expect(calendar()).not.toBeNull();
  width = 0;
  document.body.dispatchEvent(new Event('scroll'));
  expect(calendar()).toBeNull();
});

it('keeps the focus when a new reading or a step with nothing past it repaints the calendar', () => {
  open(FROM);
  calendar().querySelector('.calendar-title').click();
  key('ArrowLeft');
  range.setValue('2026-02-10', '2026-03-05');
  expect((document.activeElement as Any)?.dataset.month).toBe('2026-01');
  key('Escape');
  const next = step(S.nextMonth);
  next.focus();
  next.click();
  expect(next.disabled).toBe(true);
  expect(document.activeElement).toBe(cell('2026-03-10'));
});

it('gives way when Tab leaves it at either end, back to its date', () => {
  for (const shiftKey of [false, true]) {
    open(FROM);
    if (shiftKey) calendar().querySelector('.calendar-title').focus();
    key('Tab', { shiftKey });
    expect(calendar()).toBeNull();
    expect(document.activeElement).toBe(range.el.querySelectorAll('button')[FROM]);
  }
  open(FROM);
  key('Tab', { shiftKey: true });
  expect(calendar()).not.toBeNull();
});

it('closes on Escape, a press elsewhere, its own button and with the page, changing nothing', () => {
  open(FROM);
  key('Escape');
  expect(calendar()).toBeNull();
  expect(document.activeElement).toBe(range.el.querySelectorAll('button')[FROM]);
  open(FROM);
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(calendar()).toBeNull();
  open(FROM); open(FROM);
  expect(calendar()).toBeNull();
  open(TO);
  life.abort();
  expect(calendar()).toBeNull();
  expect(changed).toEqual([]);
});

it('stands along the bottom of a phone, over a shade whose press closes it and nothing else', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  open(FROM);
  const shade = calendar().previousElementSibling;
  expect([calendar().className, calendar().style.left, shade.className]).toEqual(['calendar is-sheet', '', 'sheet-shade']);
  // still there when the finger lifts, so the page under it is not pressed
  shade.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(shade.isConnected).toBe(true);
  shade.click();
  expect([calendar(), document.querySelector('.sheet-shade')]).toEqual([null, null]);
  expect(changed).toEqual([]);
  vi.unstubAllGlobals();
});
