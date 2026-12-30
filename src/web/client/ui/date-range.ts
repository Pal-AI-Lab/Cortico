/**
 * A range of days: one box with the two dates, each opening the same month calendar under it. The day picked for the
 * start applies at once and the calendar goes on to the end; the end's closes it. The month at its top turns it to the
 * twelve months of a year. Days are `YYYY-MM-DD`; a start left empty reaches back to the first record, and with both
 * empty the range is not known yet.
 */
import { fadeIn } from '../core/motion.ts';
import { LANGUAGE } from '../core/language.ts';
import { calendarDay } from './dates.ts';
import { DAY_MS, dayAt, dayStart } from './format.ts';
import { icon } from './icons.ts';
import { dismissable, popupPlace } from './popover.ts';
import { scrollerOf, wheelInto } from './problem.ts';
import { S } from './strings.ts';

export interface DateRange {
  el: HTMLElement;
  from(): string;
  to(): string;
  setValue(from: string, to: string): void;
}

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

export function dateRange(doc: Document, signal: AbortSignal, opts: {
  /** What each date is called. */
  labels: { from: string; to: string };
  /** The last day that can be picked. */
  today(): string;
  onChange(): void;
}): DateRange {
  type End = 'from' | 'to';
  const { labels, today, onChange } = opts;
  const value: Record<End, string> = { from: '', to: '' };
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] =>
    Object.assign(doc.createElement(tag), { className: cls, textContent: text });
  const button = (cls: string, text = ''): HTMLButtonElement => Object.assign(make('button', cls, text), { type: 'button' as const });

  const el = make('span', 'date-range');
  const ends = { from: button('date-range-end'), to: button('date-range-end') };
  el.append(ends.from, make('span', 'date-range-dash', '—'), ends.to);

  /** The open calendar, the end it picks, and the month and day it is on. */
  let box: HTMLElement | null = null, stand: ReturnType<typeof popupPlace> | null = null;
  let end: End = 'from', month = '', focused = '', hovered = '';
  /** Shows a year's months, of which `month` is the one the arrow keys are on, instead of a month's days. */
  let months = false;
  const title = button('btn sm calendar-title');
  const name = make('span');
  name.setAttribute('aria-live', 'polite');
  title.append(name, make('span', 'chev'));
  title.addEventListener('click', () => { if (months) backToDays(monthOf(focused)); else showMonths(); });
  const earliest = button('btn sm', S.earliest);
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
  const first = (): string => (end === 'to' ? value.from : '');
  const pickable = (day: string): boolean => day <= today() && day >= first();
  const hold = (day: string): string => (day > today() ? today() : day < first() ? first() : day);

  function paintEnds(): void {
    // both in this year, the short form leaves the year out; which form shows is the row's choice
    const thisYear = [value.from, value.to].every((day) => day.slice(0, 4) === today().slice(0, 4));
    for (const which of ['from', 'to'] as const) {
      const day = value[which], full = which === 'from' && !day && value.to ? S.earliest : calendarDay(day);
      ends[which].replaceChildren(make('span', 'date-full', full), make('span', 'date-short', thisYear ? calendarDay(day, false) : full));
      ends[which].setAttribute('aria-label', `${labels[which]} ${full}`);
      ends[which].setAttribute('aria-expanded', String(!!box && end === which));
    }
  }
  /** The range as it stands, or as the day under the pointer would make it. */
  function paintDays(): void {
    let { from, to } = value;
    if (hovered && pickable(hovered)) { if (end === 'from') { from = hovered; if (to < from) to = from; } else to = hovered; }
    for (const cell of grid.querySelectorAll<HTMLElement>('[data-day]')) {
      const day = cell.dataset.day!;
      cell.classList.toggle('is-in', day >= from && day <= to);
      cell.classList.toggle('is-first', day === from);
      cell.classList.toggle('is-last', day === to);
      cell.setAttribute('aria-selected', String(day === value.from || day === value.to));
      cell.setAttribute('aria-disabled', String(!pickable(day)));
      cell.tabIndex = day === focused ? 0 : -1;
    }
    steps[0]!.disabled = !!first() && month <= monthOf(first());
    steps[1]!.disabled = month >= monthOf(today());
    earliest.hidden = end === 'to';
    earliest.setAttribute('aria-pressed', String(!value.from && !!value.to));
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
      if (day === today()) cell.setAttribute('aria-current', 'date');
      weeks.at(-1)!.append(cell);
    }
    grid.replaceChildren(heads, ...weeks);
    paintDays();
  }
  function paintYear(): void {
    nameSteps();
    const year = month.slice(0, 4), least = monthOf(first()), most = monthOf(today());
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
    const least = monthOf(first()), most = monthOf(today()), year = month.slice(0, 4);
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
    if (!el.offsetWidth) { close(); return; }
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
    box = null;
    stand?.remove();
    stand = null;
    paintEnds();
  }
  function open(which: End): void {
    close();
    end = which;
    box = make('div', 'calendar');
    box.setAttribute('role', 'dialog');
    const head = make('div', 'calendar-head');
    head.append(title, earliest, ...steps);
    box.append(head, grid);
    box.addEventListener('keydown', onKey);
    box.addEventListener('wheel', (event) => { const under = scrollerOf(el); if (under) wheelInto(under, event); }, { passive: false });
    box.addEventListener('focusout', (event) => {
      const to = event.relatedTarget as Node | null;
      if (to && !box?.contains(to) && !el.contains(to)) close();
    });
    doc.body.append(box);
    stand = popupPlace(box, el, close);
    pickEnd(which);
  }
  function pickEnd(which: End): void {
    end = which;
    hovered = '';
    month = '';
    months = false;
    grid.style.height = '';
    box!.setAttribute('aria-label', labels[which]);
    grid.setAttribute('aria-label', labels[which]);
    paintEnds();
    goTo(value[which] || value.to || today());
  }
  function choose(day: string): void {
    if (day && !pickable(day)) return;
    value[end] = day;
    if (value.to < value.from || !value.to) value.to = value.from || today();
    const done = end === 'to';
    if (done) { ends.to.focus({ preventScroll: true }); close(); } else pickEnd('to');
    onChange();
  }
  function onKey(event: KeyboardEvent): void {
    if (event.key === 'Tab') {
      // past either edge the focus goes on from the date the calendar belongs to
      const stops = [title, earliest, ...steps].filter((stop) => !stop.hidden && !stop.disabled);
      if (event.target !== (event.shiftKey ? stops[0] : current())) return;
      if (event.shiftKey) event.preventDefault();
      ends[end].focus({ preventScroll: true });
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
    if (cell?.dataset.day) choose(cell.dataset.day);
    else if (cell && cell.getAttribute('aria-disabled') !== 'true') backToDays(cell.dataset.month!);
  });
  grid.addEventListener('pointerover', (event) => {
    const day = event.pointerType === 'touch' ? '' : (event.target as Element).closest<HTMLElement>('[data-day]')?.dataset.day ?? '';
    if (!months && day !== hovered) { hovered = day; paintDays(); }
  });
  grid.addEventListener('pointerleave', () => { hovered = ''; if (!months) paintDays(); });
  earliest.addEventListener('click', () => choose(''));
  for (const which of ['from', 'to'] as const) {
    ends[which].setAttribute('aria-haspopup', 'dialog');
    ends[which].addEventListener('click', () => { if (box && end === which) close(); else open(which); });
  }
  dismissable(doc, signal, { box: () => box, trigger: () => ends[end], close, follow: place });
  signal.addEventListener('abort', close, { once: true });
  paintEnds();

  return {
    el,
    from: () => value.from,
    to: () => value.to,
    setValue(from, to) {
      value.from = from;
      value.to = to;
      paintEnds();
      if (box) { if (months) paintYear(); else paintDays(); }
    },
  };
}
