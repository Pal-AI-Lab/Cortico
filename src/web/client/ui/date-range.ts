/**
 * A range of days: one box with the two dates, each opening the same calendar (calendar.ts) under it. The day picked
 * for the start applies at once and the calendar goes on to the end; the end's closes it. Days are `YYYY-MM-DD`; a
 * start left empty reaches back to the first record, and with both empty the range is not known yet.
 */
import { calendar } from './calendar.ts';
import { calendarDay } from './dates.ts';
import { S } from './strings.ts';

export interface DateRange {
  el: HTMLElement;
  from(): string;
  to(): string;
  setValue(from: string, to: string): void;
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

  /** The end the open calendar picks. */
  let end: End = 'from';
  const earliest = button('btn sm', S.earliest);
  const box = calendar(doc, signal, {
    anchor: () => el,
    trigger: () => ends[end],
    today,
    first: () => (end === 'to' ? value.from : ''),
    marked(hovered) {
      const { from, to } = value;
      if (!hovered) return { from, to };
      return end === 'from' ? { from: hovered, to: to < hovered ? hovered : to } : { from, to: hovered };
    },
    selected: (day) => day === value.from || day === value.to,
    choose,
    onClose: paintEnds,
    head: [earliest],
  });

  function paintEnds(): void {
    // both in this year, the short form leaves the year out; which form shows is the row's choice
    const thisYear = [value.from, value.to].every((day) => day.slice(0, 4) === today().slice(0, 4));
    for (const which of ['from', 'to'] as const) {
      const day = value[which], full = which === 'from' && !day && value.to ? S.earliest : calendarDay(day);
      ends[which].replaceChildren(make('span', 'date-full', full), make('span', 'date-short', thisYear ? calendarDay(day, false) : full));
      ends[which].setAttribute('aria-label', `${labels[which]} ${full}`);
      ends[which].setAttribute('aria-expanded', String(box.open && end === which));
    }
    earliest.hidden = end === 'to';
    earliest.setAttribute('aria-pressed', String(!value.from && !!value.to));
  }
  function pickEnd(which: End): void {
    end = which;
    box.show(labels[which], value[which] || value.to);
    paintEnds();
  }
  function choose(day: string): void {
    value[end] = day;
    if (value.to < value.from || !value.to) value.to = value.from || today();
    if (end === 'to') { ends.to.focus({ preventScroll: true }); box.close(); } else pickEnd('to');
    onChange();
  }
  earliest.addEventListener('click', () => choose(''));
  for (const which of ['from', 'to'] as const) {
    ends[which].setAttribute('aria-haspopup', 'dialog');
    ends[which].addEventListener('click', () => {
      const again = box.open && end === which;
      box.close();
      if (!again) pickEnd(which);
    });
  }
  paintEnds();

  return {
    el,
    from: () => value.from,
    to: () => value.to,
    setValue(from, to) {
      value.from = from;
      value.to = to;
      paintEnds();
      box.refresh();
    },
  };
}
