/** Motion helpers shared by the WebUI's pages. */
import { motionLevel } from './motion-level.ts';

export { motionLevel };

/** The durations and curves of styles.css, for a page without the stylesheet, as in the tests. */
const TIMES = { fast: 150, base: 200, slow: 280, spring: 400, scene: 500 };
const CURVES = { out: 'cubic-bezier(.32,.72,0,1)', in: 'cubic-bezier(.4,0,1,1)', pop: 'cubic-bezier(.34,1.56,.64,1)' };

/**
 * `duration` and `easing` for a script animation on `el`, read from the stylesheet: `time` names
 * `--motion-fast` and its siblings, `curve` `--motion-out` and its siblings. Below full motion the
 * stylesheet makes the overshooting curve steady.
 */
export function motionTiming(el: Element, time: keyof typeof TIMES = 'base', curve: keyof typeof CURVES = 'out'): { duration: number; easing: string } {
  const root = el.ownerDocument.documentElement, style = el.ownerDocument.defaultView?.getComputedStyle?.(root);
  const easing = style?.getPropertyValue(`--motion-${curve}`).trim();
  return { duration: cssMs(root, `--motion-${time}`, TIMES[time]), easing: easing || CURVES[curve] };
}

/** A duration the stylesheet gives `el` as a custom property (`160ms`, `.16s`), in milliseconds; `fallback` where it has none. */
export function cssMs(el: Element, name: string, fallback: number): number {
  const m = /^\s*(\d*\.?\d+)(ms|s)\s*$/.exec(el.ownerDocument.defaultView?.getComputedStyle?.(el).getPropertyValue(name) ?? '');
  return m ? Math.round(parseFloat(m[1]) * (m[2] === 's' ? 1000 : 1)) : fallback;
}

export interface FoldOptions {
  /** Which size opens and closes: the height (default) or the width. */
  axis?: 'x' | 'y';
  duration?: number;
  easing?: string;
  /** Pixels the content slides in from, or out to, along x. */
  shift?: number;
  /** Set `hidden` once a close ends (default). Without it the closed size holds until the caller removes the element. */
  hide?: boolean;
  /** Clip the content to the changing size (default). Off when the caller's own style clips it. */
  clip?: boolean;
  /** Fade the content with the size (default). Off for a box that only opens and closes. */
  fade?: boolean;
}

/**
 * Opens or closes `el` by its own measured size, with a fade alongside, so its neighbours move with
 * it. The size and every padding and margin on the axis go to zero, so the closed frame takes the
 * space `hidden` takes and the open frame the space the element ends at: nothing jumps when the
 * animation hands over to the stylesheet. Borders keep their width (the browser draws any width under
 * a pixel as a whole one); the far margin gives their width back, and the gap a flex box puts beside the
 * element. A grid's track does not go under zero, so there the row above gives the gap back (`rowAbove`).
 * Interrupted, it carries on from the size it had reached. With low motion it only toggles `hidden`.
 */
export function fold(el: HTMLElement, open: boolean, opts: FoldOptions = {}): Animation | undefined {
  const timing = motionTiming(el, 'base', 'out');
  const { axis = 'y', duration = timing.duration, easing = timing.easing, shift = 0, hide = true, clip = true, fade = true } = opts;
  const win = el.ownerDocument.defaultView!;
  const properties = axis === 'y' ? PROPERTIES.y : PROPERTIES.x;
  /** Where a fold still running has got to, read before it is cancelled. */
  let reached: Keyframe | undefined;
  if (folding.has(el)) {
    const now = win.getComputedStyle(el);
    reached = { opacity: now.opacity, transform: now.transform };
    for (const property of properties) reached[camel(property)] = now.getPropertyValue(property);
  }
  const above = folding.get(el) ?? new Map<HTMLElement, Animation>();
  const aboveAt = new Map([...above.keys()].map((item) => [item, win.getComputedStyle(item).marginBottom]));
  for (const running of [...(el.getAnimations?.() ?? []), ...above.values()]) running.cancel();
  folding.delete(el);
  if (motionLevel(win) === 'low' || !el.animate) { if (hide) el.hidden = !open; return undefined; }
  el.hidden = false;
  // Clipped, `el` holds its content's outer margins; unclipped they may reach past it. Measured as it will move, both ends agree.
  const overflow = el.style.overflow;
  if (clip) el.style.overflow = 'hidden';
  const style = win.getComputedStyle(el);
  const sides = axis === 'y' ? ['top', 'bottom'] : ['left', 'right'];
  const full: Keyframe = fade ? { opacity: 1, transform: 'none' } : { transform: 'none' };
  const none: Keyframe = { ...(fade ? { opacity: 0 } : {}), transform: shift ? `translateX(${shift}px)` : 'none' };
  for (const property of properties) {
    const key = camel(property);
    // A min size of auto cannot be interpolated and would flip halfway; from zero it grows with the size.
    const value = style.getPropertyValue(property);
    full[key] = value === 'auto' ? '0px' : value; none[key] = '0px';
  }
  if (clip) el.style.overflow = overflow;
  const borders = sides.reduce((sum, side) => sum + (parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0), 0);
  const back = borders + (hide ? gapBeside(el, win, axis) : 0);
  if (back) none[axis === 'y' ? 'marginBottom' : 'marginRight'] = `${-back}px`;
  const from = open ? none : full, to = open ? full : none;
  if (reached && !fade) delete reached.opacity;
  const motion = el.animate([reached ?? from, to], { duration, easing, fill: !open && !hide ? 'forwards' : 'none' });
  const rows = hide && axis === 'y' ? rowAbove(el, win) : { gap: 0, items: [] };
  const alongside = new Map(rows.items.map((item) => {
    const own = win.getComputedStyle(item).marginBottom, less = `${(parseFloat(own) || 0) - rows.gap}px`;
    return [item, item.animate([{ marginBottom: aboveAt.get(item) ?? (open ? less : own) }, { marginBottom: open ? own : less }], { duration, easing })];
  }));
  folding.set(el, alongside);
  if (clip) clipFor(el, motion);
  void motion.finished.then(() => { folding.delete(el); if (!open && hide) el.hidden = true; }, () => undefined);
  return motion;
}

const PROPERTIES = {
  y: ['height', 'min-height', 'padding-top', 'margin-top', 'padding-bottom', 'margin-bottom'],
  x: ['width', 'min-width', 'padding-left', 'margin-left', 'padding-right', 'margin-right'],
};
const camel = (property: string): string => property.replace(/-./g, (part) => part[1].toUpperCase());

/** The elements folding now, each with the animations of the grid row above it. */
const folding = new WeakMap<HTMLElement, Map<HTMLElement, Animation>>();

/**
 * In a grid, the items of the row above `el` and the row gap between: with that much less margin under them, the space
 * the gap takes closes with `el`. Nothing outside a grid, or where `el` is in the first row.
 */
function rowAbove(el: HTMLElement, win: Window): { gap: number; items: HTMLElement[] } {
  const none = { gap: 0, items: [] as HTMLElement[] };
  const parent = el.parentElement;
  if (!parent) return none;
  const style = win.getComputedStyle(parent);
  const gap = /grid/.test(style.display) ? parseFloat(style.rowGap) || 0 : 0;
  if (!gap) return none;
  const before: HTMLElement[] = [];
  for (let item = el.previousElementSibling as HTMLElement | null; item; item = item.previousElementSibling as HTMLElement | null) if (item.offsetHeight > 0) before.push(item);
  if (!before.length) return none;
  const last = before[0].getBoundingClientRect(), own = el.getBoundingClientRect();
  if (last.bottom > own.top + 1) return none;
  return { gap, items: before.filter((item) => { const r = item.getBoundingClientRect(); return r.bottom > last.top && r.top < last.bottom; }) };
}

/** The gap that goes with `el` when it is hidden: its parent lays its children out along `axis` and shows another one. */
function gapBeside(el: HTMLElement, win: Window, axis: 'x' | 'y'): number {
  const parent = el.parentElement;
  if (!parent) return 0;
  const style = win.getComputedStyle(parent);
  if (!/flex/.test(style.display) || !style.flexDirection.startsWith(axis === 'y' ? 'column' : 'row') || ![...parent.children].some((other) => other !== el && (other as HTMLElement).offsetHeight > 0)) return 0;
  return parseFloat(axis === 'y' ? style.rowGap : style.columnGap) || 0;
}

const clipped = new WeakMap<HTMLElement, { overflow: string; runs: number }>();
/**
 * Clips `el` while `motion` runs. Its own overflow comes back after the last of motions that overlap (a fold clicked
 * again halfway): each would otherwise keep the clip the one before set as the overflow to restore. `hidden` holds the
 * content's outer margins inside `el`; `clip` leaves them where they are without it.
 */
function clipFor(el: HTMLElement, motion: Animation, how: 'hidden' | 'clip' = 'hidden'): void {
  const entry = clipped.get(el) ?? { overflow: el.style.overflow, runs: 0 };
  entry.runs++; clipped.set(el, entry);
  el.style.overflow = how;
  const done = () => { if (--entry.runs) return; el.style.overflow = entry.overflow; clipped.delete(el); };
  void motion.finished.then(done, done);
}

const shown = new WeakMap<HTMLElement, boolean>();
/**
 * Shows or hides a part of a page as its state asks: the first call only sets it, a later one that changes it folds, and
 * one that does not leaves a running fold alone. A part inside something hidden is set at once.
 */
export function foldTo(el: HTMLElement, open: boolean, opts?: FoldOptions): void {
  const was = shown.get(el);
  if (was === open) return;
  shown.set(el, open);
  if (was === undefined || !el.parentElement?.getClientRects?.().length) { el.hidden = !open; return; }
  fold(el, open, opts);
}

export interface ResizeOptions {
  duration?: number;
  easing?: string;
  /** What `change` brought in: it fades in as the box grows or shrinks to it. */
  arriving?: Iterable<HTMLElement>;
}

/**
 * Makes `change` (new content, a panel swapped, a clamp lifted or put back) ease `el`'s height from what it was to
 * what it becomes, so what follows moves once and in one direction: nothing jumps, and a swap of two panels does not
 * dip and come back (which, at the bottom of a scrolled page, shakes the whole page). A clamp (`max-height`) is lifted
 * while it runs, so a box folding back to its clamp shrinks to it too. Interrupted, it carries on from the height it had
 * reached. With low motion only `change` runs.
 */
export function resize(el: HTMLElement, change: () => void, opts: ResizeOptions = {}): void {
  const timing = motionTiming(el, 'base', 'out');
  const { duration = timing.duration, easing = timing.easing, arriving = [] } = opts;
  const win = el.ownerDocument.defaultView;
  const from = el.getBoundingClientRect().height;
  for (const running of el.getAnimations?.() ?? []) if (running.id === 'resize') running.cancel();
  change();
  if (motionLevel(win) === 'low' || !el.animate) return;
  const to = el.getBoundingClientRect().height;
  if (Math.abs(to - from) >= .5) {
    const box = (height: number): Keyframe => ({ height: `${height}px`, minHeight: '0px', maxHeight: 'none' });
    clipFor(el, el.animate([box(from), box(to)], { id: 'resize', duration, easing }), 'clip');
  }
  for (const part of arriving) part.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing });
}

/** Fades in parts a change of layout moved, where they now stand. */
export function fadeIn(parts: Iterable<HTMLElement>): void {
  for (const part of parts) {
    if (!part.animate || motionLevel(part.ownerDocument.defaultView) === 'low') return;
    part.animate([{ opacity: 0 }, { opacity: 1 }], motionTiming(part, 'base', 'out'));
  }
}

export interface SlideOptions extends KeyframeAnimationOptions {
  /**
   * Below full motion: keep sliding (`slide`, for moves the pointer made, as a drop or a reorder), land at once
   * (`jump`), or land at once and fade in there (`fade`). At low motion nothing animates.
   */
  medium?: 'slide' | 'jump' | 'fade';
  /** Moves along one axis only: written as `translateX`/`translateY` instead of `translate`. */
  axis?: 'x' | 'y';
}

/**
 * Slides each element from where it was (`dx`, `dy` pixels from where it is now) to its place, and returns the
 * animations, one per element in the order given (none for an element that did not move or that does not animate).
 * The callers measure: before a change, the rects; after it, the offsets.
 */
export function slideFrom(moves: readonly (readonly [HTMLElement, number, number])[], opts: SlideOptions = {}): (Animation | undefined)[] {
  const { medium = 'slide', axis, ...timing } = opts;
  const level = moves.length ? motionLevel(moves[0][0].ownerDocument.defaultView) : 'high';
  return moves.map(([el, dx, dy]) => {
    if (level === 'low' || (!dx && !dy) || !el.animate) return undefined;
    if (level === 'medium' && medium === 'jump') return undefined;
    if (level === 'medium' && medium === 'fade') return el.animate([{ opacity: 0 }, { opacity: 1 }], timing);
    const from = axis === 'x' ? `translateX(${dx}px)` : axis === 'y' ? `translateY(${dy}px)` : `translate(${dx}px, ${dy}px)`;
    return el.animate([{ transform: from }, { transform: 'none' }], timing);
  });
}

export interface Reflow {
  /** Animates from the measured layout to the current one, in `container` or the one measured. */
  play(container?: HTMLElement): void;
}

const ASIDE = 24;

/**
 * Measures the items in `container` (those matching `selector`, keyed by `key`) before a change, so
 * the change can then play as motion, in steps so that nothing crosses anything: what went slides
 * sideways as it fades, as a copy where it stood; then the rest close the gap; and what appears
 * slides in from the other side as they arrive (it takes its final place at once, which the rest
 * are crossing until then). Only items in the window are animated, and an item that does not move
 * does not animate. An item is "there" while it has a box; hidden or filtered-out items count as
 * gone. With low motion `play` does nothing.
 */
export function measureReflow(container: HTMLElement, selector: string, key: (el: HTMLElement) => string | undefined): Reflow {
  const win = container.ownerDocument.defaultView;
  const before = new Map<string, { el: HTMLElement; parent: HTMLElement | null; rect: DOMRect; display: string }>();
  // Rects include a running slide, so an interrupted reflow continues from where the items are.
  if (motionLevel(win) !== 'low') for (const el of container.querySelectorAll<HTMLElement>(selector)) {
    const id = key(el), rect = el.getBoundingClientRect();
    if (id && rect.height) before.set(id, { el, parent: el.parentElement, rect, display: win!.getComputedStyle(el).display });
  }
  for (const ghost of container.querySelectorAll('.motion-ghost')) ghost.remove();
  return {
    play(target = container) {
      if (!before.size || !win || !target.animate) return;
      // below full motion nothing slides: what stays jumps to its place, and what comes and goes only fades
      const slide = motionLevel(win) === 'high';
      const inView = (rect: DOMRect) => rect.bottom > 0 && rect.top < win.innerHeight;
      const now = new Map<string, { el: HTMLElement; rect: DOMRect }>();
      for (const el of target.querySelectorAll<HTMLElement>(selector)) {
        for (const running of el.getAnimations()) if (running.id === 'reflow') running.cancel();
        const id = key(el), rect = el.getBoundingClientRect();
        if (id && rect.height) now.set(id, { el, rect });
      }
      // Items that change places with others would cross them if they slid. Only the largest set
      // that keeps its order slides; the rest leave where they were and arrive where they are.
      const order = [...before.keys()], rank = new Map(order.map((id, index) => [id, index]));
      const kept = new Set(steadiest([...now.keys()].filter(id => rank.has(id)).map(id => rank.get(id)!)).map(index => order[index]));
      const gone = [...before].filter(([id, was]) => !kept.has(id) && inView(was.rect)).map(([, was]) => was);
      // The rest wait, where they were, until what went has left; what appears waits until they have
      // (nearly) arrived.
      const moves: [HTMLElement, number, number][] = [], arrivals: HTMLElement[] = [];
      for (const [id, { el, rect }] of now) {
        const was = kept.has(id) ? before.get(id) : undefined;
        if (!was) { if (inView(rect)) arrivals.push(el); continue; }
        const dx = was.rect.left - rect.left, dy = was.rect.top - rect.top;
        if ((Math.abs(dx) > .5 || Math.abs(dy) > .5) && (inView(rect) || inView(was.rect))) moves.push([el, dx, dy]);
      }
      const leave = motionTiming(target, 'fast', 'in'), shift = motionTiming(target, 'base', 'out');
      const exit = gone.length ? leave.duration : 0, enter = exit + (slide && moves.length ? shift.duration * .8 : 0);
      const timing = (delay: number) => ({ id: 'reflow', ...shift, delay, fill: 'backwards' as const });
      slideFrom(moves, { ...timing(exit), medium: 'jump' });
      for (const el of arrivals) el.animate([{ opacity: 0, transform: slide ? `translateX(${-ASIDE}px)` : 'none' }, { opacity: 1, transform: 'none' }], timing(enter));
      // What went leaves as a copy where it stood: in its own parent while that is still shown, so
      // the styles it had there still apply.
      for (const was of gone) {
        const host = was.parent?.isConnected && was.parent.getClientRects().length && target.contains(was.parent) ? was.parent : target;
        const box = host.getBoundingClientRect();
        if (win.getComputedStyle(host).position === 'static') host.style.position = 'relative';
        const ghost = was.el.cloneNode(true) as HTMLElement;
        ghost.classList.add('motion-ghost'); ghost.inert = true; ghost.setAttribute('aria-hidden', 'true');
        // The copy must not answer to lookups meant for the real item.
        for (const attr of ['id', 'data-name', 'data-key']) for (const node of [ghost, ...ghost.querySelectorAll(`[${attr}]`)]) node.removeAttribute(attr);
        Object.assign(ghost.style, {
          position: 'absolute', display: was.display, margin: '0', pointerEvents: 'none', boxSizing: 'border-box',
          left: `${was.rect.left - box.left - host.clientLeft + host.scrollLeft}px`, top: `${was.rect.top - box.top - host.clientTop + host.scrollTop}px`,
          width: `${was.rect.width}px`, height: `${was.rect.height}px`,
        });
        host.append(ghost);
        const out = ghost.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: slide ? `translateX(${ASIDE}px)` : 'none' }], { ...leave, fill: 'forwards' });
        void out.finished.then(() => ghost.remove(), () => ghost.remove());
      }
    },
  };
}

/** The longest run of `values` that increases (not necessarily adjacent), as values. */
export function steadiest(values: readonly number[]): number[] {
  const tails: number[] = [], links = new Array<number>(values.length);
  values.forEach((value, index) => {
    let low = 0, high = tails.length;
    while (low < high) { const mid = (low + high) >> 1; if (values[tails[mid]] < value) low = mid + 1; else high = mid; }
    links[index] = low ? tails[low - 1] : -1; tails[low] = index;
  });
  const run: number[] = [];
  for (let index = tails.length ? tails[tails.length - 1] : -1; index >= 0; index = links[index]) run.unshift(values[index]);
  return run;
}
