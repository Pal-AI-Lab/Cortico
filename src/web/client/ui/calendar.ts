/**
 * The calendar that opens beside a control: a month of days, and the twelve months of a year behind the month at its
 * top. What it picks is its owner's: a range of days (date-range.ts) or a day with a time (day-time.ts). Days are
 * `YYYY-MM-DD`.
 */
import { fadeIn } from '../core/motion.ts';
import { LANGUAGE } from '../core/language.ts';
import { DAY_MS, dayAt, dayStart } from './format.ts';
import { icon } from './icons.ts';
import type { PlaceOptions } from './place.ts';
import { dismissable, popupPlace } from './popover.ts';
import { scrollerOf, wheelInto } from './problem.ts';
import { S } from './strings.ts';

const pad = (n: number): string => String(n).padStart(2, '0');
const utc = (day: string): Date => new Date(dayStart(day));
export const addDays = (day: string, n: number): string => dayAt(dayStart(day) + n * DAY_MS);
const monthOf = (day: string): string => day.slice(0, 7);
const addMonths = (month: string, n: number): string => {
  const [year, m] = month.split('-').map(Number) as [number, number];
  const at = year * 12 + m - 1 + n;
  return `${Math.floor(at / 12)}-${pad(at % 12 + 1)}`;
};
const lastOf = (month: string): string => addDays(`${addMonths(month, 1)}-01`, -1);

/** The weekday a week starts with where the language is spoken, 0 for Sunday. */
function weekStart(): number {
  const locale = new Intl.Locale(LANGUAGE) as Intl.Locale & { getWeekInfo?(): { firstDay: number }; weekInfo?: { firstDay: number } };
  return (locale.getWeekInfo?.() ?? locale.weekInfo ?? { firstDay: 1 }).firstDay % 7;
}

export interface CalendarOptions {
  /** What the calendar stands beside, and the control that opens it, where the focus goes back. */
  anchor(): HTMLElement;
  trigger(): HTMLElement;
  place?: PlaceOptions;
  /** The last day that can be picked, and the first, '' for none. */
  today(): string;
  first(): string;
  /** Whether a day between the two can be picked; absent, every one can. */
  has?(day: string): boolean;
  /** Whether there is anything before `month`; absent, there always is. */
  earlier?(month: string): boolean;
  /** The days marked as picked; with `hovered`, as picking that day would leave them. */
  marked(hovered: string): { from: string; to: string };
  /** Whether `day` is one of the picked ones, for a screen reader. */
  selected(day: string): boolean;
  choose(day: string): void;
  /** A month's days are about to show. */
  onMonth?(month: string): void;
  onClose?(): void;
  /** Buttons between the month and the steps, and a row under the days. */
  head?: HTMLButtonElement[];
  foot?: HTMLElement;
}

export interface Calendar {
  readonly open: boolean;
  /** Opens it, or turns the open one, to `day`, called `label`. */
  show(label: string, day: string): void;
  close(): void;
  /** Paints the days anew: what is marked or can be picked changed. */
  refresh(): void;
}

export function calendar(doc: Document, signal: AbortSignal, opts: CalendarOptions): Calendar {
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] =>
    Object.assign(doc.createElement(tag), { className: cls, textContent: text });
  const button = (cls: string, text = ''): HTMLButtonElement => Object.assign(make('button', cls, text), { type: 'button' as const });

  /** The open calendar, and the month and day it is on. */
  let box: HTMLElement | null = null, stand: ReturnType<typeof popupPlace> | null = null;
  let month = '', focused = '', hovered = '';
  /** Shows a year's months, of which `month` is the one the arrow keys are on, instead of a month's days. */
  let months = false;
  const title = button('btn sm calendar-title');
  const name = make('span');
  name.setAttribute('aria-live', 'polite');
  title.append(name, make('span', 'chev'));
  title.addEventListener('click', () => { if (months) backToDays(monthOf(focused)); else showMonths(); });
  const steps = [-1, 1].map((by) => {
    const step = button('btn calendar-step');
    step.append(icon(doc, by < 0 ? 'chevron-left' : 'chevron-right'));
    step.addEventListener('click', () => {
      if (months) goToMonth(addMonths(month, by * 12), false); else turn(by);
      // the last step there is turns its button off, which would drop the focus
      if (step.disabled) current()?.focus({ preventScroll: true });
    });
    return step;
  });
  const grid = make('div', 'calendar-grid');
  grid.setAttribute('role', 'grid');

  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LANGUAGE, { ...options, timeZone: 'UTC' });
  const pickable = (day: string): boolean => day <= opts.today() && day >= opts.first() && (opts.has?.(day) ?? true);
  const hold = (day: string): string => (day > opts.today() ? opts.today() : day < opts.first() ? opts.first() : day);

  function paintDays(): void {
    const { from, to } = opts.marked(hovered && pickable(hovered) ? hovered : '');
    for (const cell of grid.querySelectorAll<HTMLElement>('[data-day]')) {
      const day = cell.dataset.day!;
      cell.classList.toggle('is-in', day >= from && day <= to);
      cell.classList.toggle('is-first', day === from);
      cell.classList.toggle('is-last', day === to);
      cell.setAttribute('aria-selected', String(opts.selected(day)));
      cell.setAttribute('aria-disabled', String(!pickable(day)));
      cell.tabIndex = day === focused ? 0 : -1;
    }
    steps[0]!.disabled = (!!opts.first() && month <= monthOf(opts.first())) || opts.earlier?.(month) === false;
    steps[1]!.disabled = month >= monthOf(opts.today());
  }
  function nameSteps(): void {
    title.setAttribute('aria-expanded', String(months));
    steps[0]!.setAttribute('aria-label', months ? S.prevYear : S.prevMonth);
    steps[1]!.setAttribute('aria-label', months ? S.nextYear : S.nextMonth);
  }
  function paintMonth(): void {
    nameSteps();
    name.textContent = format({ year: 'numeric', month: 'long' }).format(utc(`${month}-01`));
    const start = weekStart(), letter = format({ weekday: 'narrow' }), whole = format({ weekday: 'long' }), spoken = format({ dateStyle: 'full' });
    const row = (): HTMLElement => { const week = make('div', 'calendar-week'); week.setAttribute('role', 'row'); return week; };
    const heads = row();
    for (let i = 0; i < 7; i++) {
      // 2023-01-01 was a Sunday
      const day = utc(addDays('2023-01-01', start + i)), head = make('span', 'calendar-weekday', letter.format(day));
      head.setAttribute('role', 'columnheader');
      head.setAttribute('aria-label', whole.format(day));
      heads.append(head);
    }
    const weeks: HTMLElement[] = [];
    for (let day = `${month}-01`; monthOf(day) === month; day = addDays(day, 1)) {
      const column = (utc(day).getUTCDay() - start + 7) % 7;
      if (!weeks.length || !column) weeks.push(row());
      const cell = button('calendar-day');
      cell.append(make('span', '', String(Number(day.slice(8)))));
      cell.dataset.day = day;
      cell.style.gridColumn = String(column + 1);
      cell.setAttribute('role', 'gridcell');
      cell.setAttribute('aria-label', spoken.format(utc(day)));
      if (day === opts.today()) cell.setAttribute('aria-current', 'date');
      weeks.at(-1)!.append(cell);
    }
    grid.replaceChildren(heads, ...weeks);
    paintDays();
    opts.onMonth?.(month);
  }
  function paintYear(): void {
    nameSteps();
    const year = month.slice(0, 4), least = monthOf(opts.first()), most = monthOf(opts.today());
    name.textContent = format({ year: 'numeric' }).format(utc(`${year}-01-01`));
    const short = format({ month: 'short' }), whole = format({ year: 'numeric', month: 'long' });
    const held = grid.contains(doc.activeElement);
    grid.replaceChildren(...[0, 4, 8].map((from) => {
      const row = make('div', 'calendar-months');
      row.setAttribute('role', 'row');
      for (let i = from + 1; i <= from + 4; i++) {
        const at = `${year}-${pad(i)}`, cell = button('calendar-month', short.format(utc(`${at}-01`)));
        cell.dataset.month = at;
        cell.tabIndex = at === month ? 0 : -1;
        cell.setAttribute('role', 'gridcell');
        cell.setAttribute('aria-label', whole.format(utc(`${at}-01`)));
        cell.setAttribute('aria-selected', String(at === monthOf(focused)));
        cell.setAttribute('aria-disabled', String(at < least || at > most));
        if (at === most) cell.setAttribute('aria-current', 'date');
        row.append(cell);
      }
      return row;
    }));
    steps[0]!.disabled = year <= least.slice(0, 4);
    steps[1]!.disabled = year >= most.slice(0, 4);
    if (held) current()?.focus({ preventScroll: true });
  }
  /** Moves among the months, holding to those with a day to pick. */
  function goToMonth(next: string, focus = true): void {
    const least = monthOf(opts.first()), most = monthOf(opts.today()), year = month.slice(0, 4);
    month = next > most ? most : next < least ? least : next;
    paintYear();
    if (month.slice(0, 4) !== year) fadeIn(grid.querySelectorAll<HTMLElement>('.calendar-month'));
    if (focus) current()?.focus({ preventScroll: true });
  }
  function showMonths(): void {
    // the box keeps its size, so the way back is where the way in was
    grid.style.height = `${grid.offsetHeight}px`;
    months = true;
    hovered = '';
    goToMonth(month);
    fadeIn(grid.querySelectorAll<HTMLElement>('.calendar-month'));
  }
  function backToDays(to: string): void {
    const day = `${to}-${focused.slice(8)}`;
    months = false;
    month = '';
    grid.style.height = '';
    goTo(day > lastOf(to) ? lastOf(to) : day);
  }
  /** The cell the arrow keys are on. */
  const current = () => grid.querySelector<HTMLElement>(months ? `[data-month="${month}"]` : `[data-day="${focused}"]`);
  function place(): void {
    if (!opts.anchor().offsetWidth) { close(); return; }
    stand!.place();
  }
  /** Shows `next`'s month and makes it the day the arrow keys move from. */
  function goTo(next: string, focus = true): void {
    focused = hold(next);
    if (monthOf(focused) !== month) {
      month = monthOf(focused);
      hovered = '';
      paintMonth();
      if (box) { fadeIn(grid.querySelectorAll<HTMLElement>('.calendar-day')); place(); }
    } else paintDays();
    if (focus) current()?.focus({ preventScroll: true });
  }
  function turn(by: number, focus = false): void {
    const to = addMonths(month, by), day = `${to}-${focused.slice(8)}`;
    goTo(day > lastOf(to) ? lastOf(to) : day, focus);
  }
  function close(): void {
    const was = box;
    box = null;
    stand?.remove();
    stand = null;
    if (was) opts.onClose?.();
  }
  function open(): void {
    box = make('div', 'calendar');
    box.setAttribute('role', 'dialog');
    const head = make('div', 'calendar-head');
    head.append(title, ...opts.head ?? [], ...steps);
    box.append(head, grid, ...opts.foot ? [opts.foot] : []);
    box.addEventListener('keydown', onKey);
    box.addEventListener('wheel', (event) => { const under = scrollerOf(opts.anchor()); if (under) wheelInto(under, event); }, { passive: false });
    box.addEventListener('focusout', (event) => {
      const to = event.relatedTarget as Node | null;
      if (to && !box?.contains(to) && !opts.anchor().contains(to)) close();
    });
    doc.body.append(box);
    stand = popupPlace(box, opts.anchor(), close, opts.place);
  }
  function onKey(event: KeyboardEvent): void {
    if (event.key === 'Tab') {
      // past either edge the focus goes on from the control the calendar belongs to
      const stops = [title, ...opts.head ?? [], ...steps].filter((stop) => !stop.hidden && !stop.disabled);
      if (event.target !== (event.shiftKey ? stops[0] : [...opts.foot?.querySelectorAll('input') ?? []].at(-1) ?? current())) return;
      if (event.shiftKey) event.preventDefault();
      opts.trigger().focus({ preventScroll: true });
      close();
      return;
    }
    if (months) {
      const at = Number(month.slice(5)) - 1;
      const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4, Home: -(at % 4), End: 3 - at % 4, PageUp: -12, PageDown: 12 }[event.key];
      // Escape first leaves the months, not the calendar
      if (event.key === 'Escape') { event.stopPropagation(); backToDays(monthOf(focused)); }
      else if (by !== undefined && (event.target as Element).closest('[data-month]')) goToMonth(addMonths(month, by));
      else return;
      event.preventDefault();
      return;
    }
    if (!(event.target as Element).closest('[data-day]')) return;
    const column = (utc(focused).getUTCDay() - weekStart() + 7) % 7;
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -column, End: 6 - column }[event.key];
    if (by !== undefined) goTo(addDays(focused, by));
    else if (event.key === 'PageUp' || event.key === 'PageDown') turn((event.key === 'PageUp' ? -1 : 1) * (event.shiftKey ? 12 : 1), true);
    else return;
    event.preventDefault();
  }
  grid.addEventListener('click', (event) => {
    const cell = (event.target as Element).closest<HTMLElement>('[data-day], [data-month]');
    if (cell?.dataset.day) { if (pickable(cell.dataset.day)) opts.choose(cell.dataset.day); }
    else if (cell && cell.getAttribute('aria-disabled') !== 'true') backToDays(cell.dataset.month!);
  });
  grid.addEventListener('pointerover', (event) => {
    const day = event.pointerType === 'touch' ? '' : (event.target as Element).closest<HTMLElement>('[data-day]')?.dataset.day ?? '';
    if (!months && day !== hovered) { hovered = day; paintDays(); }
  });
  grid.addEventListener('pointerleave', () => { hovered = ''; if (!months) paintDays(); });
  dismissable(doc, signal, { box: () => box, trigger: opts.trigger, close, follow: place });
  signal.addEventListener('abort', close, { once: true });

  return {
    get open() { return !!box; },
    show(label, day) {
      if (!box) open();
      hovered = '';
      month = '';
      months = false;
      grid.style.height = '';
      box!.setAttribute('aria-label', label);
      grid.setAttribute('aria-label', label);
      goTo(day || opts.today());
    },
    close,
    refresh() { if (box) { if (months) paintYear(); else paintDays(); } },
  };
}
