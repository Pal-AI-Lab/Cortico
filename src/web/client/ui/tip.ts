/**
 * Showing and hiding a hint box (`.u-tip`, styles.css), hidden by its `hidden` class. It fades in when shown and fades
 * out over `--tip-out` when hidden (`.u-tip.leaving`); shown again while fading out, it stays. With low motion it goes
 * at once.
 */
import { cssMs, motionLevel } from '../core/motion.ts';

/** How long a box fades out where the stylesheet does not say. */
const LEAVE_MS = 150;
const leaving = new WeakMap<HTMLElement, number>();

function stay(el: HTMLElement): void {
  el.ownerDocument.defaultView?.clearTimeout(leaving.get(el));
  leaving.delete(el);
  el.classList.remove('leaving');
}

export function showTip(el: HTMLElement): void {
  stay(el);
  el.classList.remove('hidden');
}

/** Fades `el` out, or hides it at once (`now`, a press or a scroll, or low motion). */
export function hideTip(el: HTMLElement, now = false): void {
  const win = el.ownerDocument.defaultView;
  if (el.classList.contains('hidden')) return;
  if (now || !win || motionLevel(win) === 'low') { stay(el); el.classList.add('hidden'); return; }
  // already fading out: calling again (a hint hidden on every wheel step) does not put the end off
  if (leaving.has(el)) return;
  el.classList.add('leaving');
  leaving.set(el, win.setTimeout(() => { stay(el); el.classList.add('hidden'); }, cssMs(el, '--tip-out', LEAVE_MS)));
}
