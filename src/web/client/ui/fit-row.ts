/**
 * Parts of a page that follow the room they get rather than the window: a row that gives way in steps when its parts do
 * not fit (`fitRow`), and a call when an element crosses a width (`atWidth`), the one its `@container` rule names.
 */
import { measureReflow } from '../core/motion.ts';

export interface FitRowOptions {
  /** How many steps the row can take. The last one is taken whether or not the parts then fit. */
  steps: number | (() => number);
  /** The parts that slide or fade when a step changes: a selector inside the row, none of them inside another. */
  parts: string;
  /** Lays the row out for a step; by default it only writes `data-fit`, and the stylesheet says what each step leaves out. */
  apply?(step: number): void;
  /** Runs once the step is settled. */
  settled?(): void;
}

/**
 * Keeps `row` at the first step whose parts fit it, 0 being everything. A part keeps its own width (`flex: none`) and the
 * row does not wrap, except in a last step that wraps or cuts. The steps play as motion while the row itself changes
 * width; new content lands at once. Returns the call to make after the row's content was replaced.
 */
export function fitRow(row: HTMLElement, signal: AbortSignal, opts: FitRowOptions): () => void {
  const view = row.ownerDocument.defaultView;
  const { parts, settled, apply = (step: number) => { row.dataset.fit = String(step); } } = opts;
  const last = (): number => (typeof opts.steps === 'function' ? opts.steps() : opts.steps);
  const keys = new WeakMap<HTMLElement, string>();
  let made = 0, step = 0, width = 0;
  const key = (el: HTMLElement): string | undefined => {
    if (el.classList.contains('motion-ghost')) return undefined;
    if (!keys.has(el)) keys.set(el, String(made++));
    return keys.get(el);
  };
  // offsets, not rects: a part still sliding counts where it will stand
  const fits = (): boolean => ([...row.children] as HTMLElement[]).every((part) => {
    if (!part.offsetWidth || view!.getComputedStyle(part).position === 'absolute') return true;
    const start = part.offsetParent === row ? 0 : row.offsetLeft;
    return part.offsetLeft - start + part.offsetWidth <= row.clientWidth + 1;
  });
  const fit = (): void => {
    const now = row.clientWidth;
    if (!view || !now) return;
    const max = last();
    let next = 0;
    for (; next <= max; next++) { apply(next); if (next === max || fits()) break; }
    if (next !== step && width && width !== now) {
      apply(step); settled?.();
      const before = measureReflow(row, parts, key);
      apply(next); settled?.();
      before.play();
    } else settled?.();
    step = next;
    width = now;
  };
  apply(0);
  if (view?.ResizeObserver) {
    const size = new view.ResizeObserver(fit);
    size.observe(row);
    for (const part of row.children) size.observe(part);
    signal.addEventListener('abort', () => size.disconnect(), { once: true });
  }
  return fit;
}

/**
 * Calls `change` each time `el`'s content box crosses `max` pixels, laid out but not painted yet. The returned call says
 * which side it is on now. An element not laid out counts as wide; one that turns out narrow once it is, is told with `first`.
 */
export function atWidth(el: HTMLElement, signal: AbortSignal, max: number, change: (narrow: boolean, first: boolean) => void): () => boolean {
  const view = el.ownerDocument.defaultView;
  const narrow = (): boolean => {
    if (!view || !el.clientWidth) return false;
    const style = view.getComputedStyle(el);
    return el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0) <= max;
  };
  if (view?.ResizeObserver) {
    let was = narrow(), seen = false;
    const size = new view.ResizeObserver(() => {
      if (!el.clientWidth) return;
      const now = narrow(), crossed = now !== was, first = !seen;
      was = now;
      seen = true;
      if (crossed) change(now, first);
    });
    size.observe(el);
    signal.addEventListener('abort', () => size.disconnect(), { once: true });
  }
  return narrow;
}
