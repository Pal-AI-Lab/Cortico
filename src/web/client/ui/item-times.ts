/**
 * Times in a thread of items (the console's timeline), always on this computer's clock as it is now:
 * a time recorded in another timezone is converted, and no zone is named. Items five minutes apart or more have a
 * divider between them: `14:32`, “昨天 14:32”, `12-03 14:32`, `2025-12-03 14:32`. An item's full time shows beside it
 * once the pointer rests on it: `2026-12-31 14:32:05`. Only “yesterday” is a word, as the language says it (Intl).
 */
import { LANGUAGE } from '../core/language.ts';

/** Two items this far apart or more have a divider between them. */
export const GAP_MS = 5 * 60_000;

const pad = (n: number): string => String(n).padStart(2, '0');
/** This computer's date at `d`, `YYYY-MM-DD`. */
export const dayOf = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clock = (d: Date): string => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

let yesterdayWord: string | null = null;
const yesterday = (): string => {
  if (yesterdayWord === null) {
    const word = new Intl.RelativeTimeFormat(LANGUAGE, { numeric: 'auto' }).format(-1, 'day');
    yesterdayWord = word.charAt(0).toLocaleUpperCase(LANGUAGE) + word.slice(1);
  }
  return yesterdayWord;
};

/** This computer's date at `ms` and its timezone's offset then: shown times change when either does. */
export function clockKey(ms: number): string {
  const d = new Date(ms);
  return `${dayOf(d)}|${d.getTimezoneOffset()}`;
}

/** A divider's label for `ms`, against `now`. */
export function dividerLabel(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const today = new Date(now);
  if (dayOf(d) === dayOf(today)) return clock(d);
  const before = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (dayOf(d) === dayOf(before)) return `${yesterday()} ${clock(d)}`;
  if (d.getFullYear() === today.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock(d)}`;
  return `${dayOf(d)} ${clock(d)}`;
}

/** The full time of `ms`, to the second. */
export function fullTime(ms: number): string {
  const d = new Date(ms);
  return `${dayOf(d)} ${clock(d)}:${pad(d.getSeconds())}`;
}

/** How long the pointer rests on an item before its time shows beside it; every item waits this long anew. */
const HOVER_MS = 1000;

/** Gives `el` the time `ms` to show beside it on hover, and to be found by (`data-ms`). */
export function timed(el: HTMLElement, ms: number): HTMLElement {
  if (Number.isFinite(ms)) { el.setAttribute('data-time', fullTime(ms)); el.setAttribute('data-ms', String(ms)); }
  else { el.removeAttribute('data-time'); el.removeAttribute('data-ms'); }
  return el;
}

/** A divider saying `text`, which is the time `ms` where given. */
export function timeDivider(doc: Document, text: string, ms?: number): HTMLElement {
  const el = doc.createElement('div');
  el.className = 'time-divider';
  // a separator's own content is not read out
  el.setAttribute('role', 'separator');
  el.setAttribute('aria-label', text);
  const label = doc.createElement(ms === undefined ? 'span' : 'time');
  if (ms !== undefined) label.setAttribute('datetime', new Date(ms).toISOString());
  label.textContent = text;
  el.append(label);
  return el;
}

/** Shows the time of the `timed` item under the pointer, in `beside(item)`; the stylesheet places it (`.item-time`). */
export function hoverTimes(root: HTMLElement, signal: AbortSignal, beside: (el: HTMLElement) => HTMLElement = (el) => el): void {
  // the item the pointer rests on, its time shown or about to be
  let hovered: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const show = (el: HTMLElement): void => {
    const box = beside(el);
    let time = box.querySelector<HTMLElement>(':scope > .item-time');
    if (!time) {
      time = root.ownerDocument.createElement('span');
      time.className = 'item-time';
      time.setAttribute('aria-hidden', 'true');
      // the outer one is as tall as the item, and the text stays in view along it
      time.append(root.ownerDocument.createElement('span'));
      box.append(time);
    }
    time.firstElementChild!.textContent = el.getAttribute('data-time') ?? '';
    box.classList.add('show-time');
  };
  const hide = (): void => {
    clearTimeout(timer);
    if (hovered) beside(hovered).classList.remove('show-time');
    hovered = null;
  };
  root.addEventListener('pointerover', (event) => {
    const el = event.pointerType === 'touch' ? null : (event.target as Element).closest<HTMLElement>('[data-time]');
    if (el === hovered) return;
    hide();
    if (!el) return;
    hovered = el;
    timer = setTimeout(() => show(el), HOVER_MS);
  }, { signal });
  root.addEventListener('pointerleave', hide, { signal });
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
}
