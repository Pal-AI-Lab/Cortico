/**
 * Picks a moment: the calendar (calendar.ts) opens from `trigger` with a time under it. A day picked applies at once,
 * from its start; a time typed applies to the day marked, and the calendar stays open for another. The time is one field of
 * two parts: the one the caret is in is selected whole, typed over, or stepped by the up and down keys; the wheel
 * steps the one under the pointer. Enter closes it.
 */
import { calendar, type CalendarOptions } from './calendar.ts';

export interface Moment { day: string; hour: number; minute: number }

/** A run of steps is over this long after the last one. */
const STEPS_MS = 150;
/** A wheel's notch is at least this much. */
const NOTCH_PX = 40;
const pad = (n: number): string => String(n).padStart(2, '0');

export function dayTime(doc: Document, signal: AbortSignal, opts: Pick<CalendarOptions, 'place' | 'today' | 'has' | 'earlier' | 'onMonth'> & {
  trigger: HTMLElement;
  labels: { title: string; time: string };
  /** What is marked when it opens. */
  start(): Moment;
  onPick(moment: Moment): void;
}): { refresh(): void } {
  const { trigger, labels, start, onPick, ...shared } = opts;
  let value: Moment = { day: '', hour: 0, minute: 0 };
  const foot = doc.createElement('div');
  foot.className = 'calendar-time';
  const caption = doc.createElement('span');
  caption.textContent = labels.time;
  const field = doc.createElement('input');
  field.type = 'text';
  field.inputMode = 'numeric';
  field.autocomplete = 'off';
  field.className = 'field';
  field.setAttribute('aria-label', labels.time);
  foot.append(caption, field);
  type Part = 'hour' | 'minute';
  const LIMIT: Record<Part, number> = { hour: 24, minute: 60 };
  const part = (): Part => ((field.selectionStart ?? 0) > field.value.indexOf(':') ? 'minute' : 'hour');
  const paint = (): void => { field.value = `${pad(value.hour)}:${pad(value.minute)}`; };
  const select = (which: Part): void => { if (which === 'hour') field.setSelectionRange(0, 2); else field.setSelectionRange(3, 5); };
  // a run of steps applies where it ends
  let settling: ReturnType<typeof setTimeout> | undefined;
  const pick = (wait = 0): void => {
    clearTimeout(settling);
    if (wait) settling = setTimeout(() => onPick({ ...value }), wait); else onPick({ ...value });
  };
  signal.addEventListener('abort', () => clearTimeout(settling), { once: true });
  const set = (hour: number, minute: number, next: Part | null, wait = 0): void => {
    const same = hour === value.hour && minute === value.minute;
    value = { ...value, hour, minute };
    paint();
    if (next) select(next);
    if (!same) pick(wait);
  };
  /** What stands in the field, each part held to its limit; null when it is not a time. */
  const read = (): [string, string] | null => {
    const m = /^\s*(\d{0,2})\s*[:：]\s*(\d{0,2})\s*$/.exec(field.value) ?? /^\s*(\d{1,2})(\d{2})\s*$/.exec(field.value);
    return m && [m[1]!, m[2]!];
  };
  const held = (digits: string, which: Part): number => Math.min(LIMIT[which] - 1, Number(digits));
  const take = (next: Part | null): void => {
    const now = read();
    if (now) set(held(now[0], 'hour'), held(now[1], 'minute'), next); else { paint(); if (next) select(next); }
  };
  const step = (which: Part, by: number): void => {
    const now = read(), hour = now ? held(now[0], 'hour') : value.hour, minute = now ? held(now[1], 'minute') : value.minute;
    const turn = (n: number): number => (((n + by) % LIMIT[which]) + LIMIT[which]) % LIMIT[which];
    set(which === 'hour' ? turn(hour) : hour, which === 'minute' ? turn(minute) : minute, doc.activeElement === field ? which : null, STEPS_MS);
  };
  /** What a touchpad has moved short of a step. */
  let rolled = 0;
  field.addEventListener('wheel', (event) => {
    if (event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    event.stopPropagation();
    if (Math.sign(rolled) !== Math.sign(event.deltaY)) rolled = 0;
    rolled += event.deltaMode ? event.deltaY * 33 : event.deltaY;
    // a wheel's notch is one step however far it says it goes
    if (Math.abs(rolled) < NOTCH_PX) return;
    const box = field.getBoundingClientRect();
    step(event.clientX < box.left + box.width / 2 ? 'hour' : 'minute', rolled < 0 ? 1 : -1);
    rolled = 0;
  }, { passive: false });
  field.addEventListener('focus', () => select('hour'));
  field.addEventListener('click', () => select(part()));
  field.addEventListener('input', (event) => {
    const now = read(), which = part();
    // a colon typed after the hour goes on to the minute
    if (!now) { const on = /[:：]/.test((event as InputEvent).data ?? ''); paint(); select(on ? 'minute' : which); return; }
    const digits = now[which === 'hour' ? 0 : 1];
    // one digit waits for a second one, unless none can follow it
    if (digits.length === 2 || Number(digits) * 10 >= LIMIT[which]) take('minute');
  });
  field.addEventListener('blur', () => take(null));
  field.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    const by = { ArrowUp: 1, ArrowDown: -1 }[event.key], which = part();
    if (by !== undefined) {
      event.preventDefault();
      step(which, by);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      take(event.key === 'ArrowLeft' ? 'hour' : 'minute');
    } else if (event.key === 'Enter') {
      event.preventDefault();
      take(which);
      trigger.focus({ preventScroll: true });
      box.close();
    }
  });

  const box = calendar(doc, signal, {
    ...shared,
    anchor: () => trigger,
    trigger: () => trigger,
    first: () => '',
    marked: () => ({ from: value.day, to: value.day }),
    selected: (day) => day === value.day,
    choose(day) {
      value = { day, hour: 0, minute: 0 };
      paint();
      box.refresh();
      pick();
    },
    onClose: () => trigger.setAttribute('aria-expanded', 'false'),
    foot,
  });
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.addEventListener('click', () => {
    if (box.open) { box.close(); return; }
    value = start();
    paint();
    box.show(labels.title, value.day);
    trigger.setAttribute('aria-expanded', 'true');
  }, { signal });
  return { refresh: () => box.refresh() };
}
