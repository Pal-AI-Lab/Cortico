/**
 * An operation's outcome, shown in a popover beside the control that started it. An error shakes the
 * control and stays until dismissed; a success goes by itself after DONE_MS, counted again once the pointer leaves it. The popover follows the control
 * while the page scrolls, and long messages scroll inside it. One popover per page; a new one replaces the last.
 */
import { contentEdges } from './content-edges.ts';
import { errText, isAbort } from './errors.ts';
import { icon } from './icons.ts';
import { readable } from './readable.ts';
import { S } from './strings.ts';
import type { Disposable, WebUi } from '../../shared/client-panel.ts';

export type Tone = 'ok' | 'bad';
/** How long a success stays. */
export const DONE_MS = 4000;
/** Reacquire a re-rendered control when the original node leaves the page. */
export type ProblemAnchor = Element | (() => Element | null | undefined);
export interface ProblemPopover { show(anchor: ProblemAnchor, text: string, tone?: Tone): void; hide(): void; readonly open: boolean }
const popovers = new WeakMap<Document, WeakMap<AbortSignal, ProblemPopover>>();

/** Capture the initiating control before awaiting. A removed or offscreen control uses a toast. */
export function actionProblem(ui: Pick<WebUi, 'toast'>, doc: Document, signal: AbortSignal) {
  const popup = problemPopover(doc, signal);
  let notification: Disposable | undefined;
  signal.addEventListener('abort', () => notification?.dispose(), { once: true });
  return (anchor: Element | null | undefined, text: string, tone: Tone = 'bad'): void => {
    if (signal.aborted) return;
    notification?.dispose(); notification = undefined;
    if (problemAnchorVisible(anchor) && onScreen(anchor)) popup.show(anchor, text, tone);
    else { popup.hide(); notification = ui.toast(tone === 'bad' ? readable(text) : text, tone); }
  };
}

/** Whether any of `anchor` shows in the window and in what it scrolls with. */
function onScreen(anchor: Element): boolean {
  const rect = anchor.getBoundingClientRect(), scroller = scrollerOf(anchor)?.getBoundingClientRect();
  return rect.bottom > Math.max(0, scroller?.top ?? 0)
    && rect.top < Math.min(anchor.ownerDocument.documentElement.clientHeight, scroller?.bottom ?? Infinity);
}

/** A control can remain mounted while its page, drawer or disclosure is hidden. */
export function problemAnchorVisible(anchor: Element | null | undefined): anchor is Element {
  if (!anchor?.isConnected || anchor.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const win = anchor.ownerDocument.defaultView!;
  for (let node: Element | null = anchor; node; node = node.parentElement) {
    const style = win.getComputedStyle(node);
    if ((node as HTMLElement).inert) return false;
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (node instanceof win.HTMLDetailsElement && !node.open && !node.querySelector('summary')?.contains(anchor)) return false;
  }
  return true;
}

/** A failed list read stays with that list; retry never repeats a mutation. */
export function listProblem(doc: Document, text: string, retry?: () => Promise<unknown>): HTMLElement {
  const box = doc.createElement('div'); box.className = 'list-problem'; box.setAttribute('role', 'status');
  const message = doc.createElement('span'); message.textContent = readable(text, true);
  if (!retry) { box.append(message); return box; }
  const button = doc.createElement('button'); button.type = 'button'; button.className = 'btn secondary sm'; button.textContent = S.retry;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await retry(); }
    catch (error) { message.textContent = readable(errText(error), true); }
    finally { button.disabled = false; }
  });
  box.append(message, button); return box;
}

export interface ReadFeedback {
  /** Goes above what is read; takes no room while there is nothing to say. */
  readonly el: HTMLElement;
  /** It was read: the problem goes. */
  ok(): void;
  /** It could not be read: says why with a button to try again. False when the page was left meanwhile and nothing is shown. */
  failed(err: unknown): boolean;
  /** Says `text` with the same button. */
  say(text: string): void;
  readonly loaded: boolean;
}

/**
 * The state of something a page reads and may read again (a list, the settings). `words` makes the sentence of the reason;
 * `body` is emptied when the first reading fails, as it only holds the note that it is loading, and keeps what was read before
 * when a later one does.
 */
export function readFeedback(doc: Document, opts: {
  retry: () => Promise<unknown>; signal: AbortSignal; words?: (why: string) => string; body?: HTMLElement;
}): ReadFeedback {
  const el = doc.createElement('div'); el.className = 'read-feedback';
  let loaded = false, said = '';
  const say = (text: string) => {
    // read again every few seconds, the same problem keeps its button as it is
    if (text === said && el.firstChild) return;
    said = text;
    el.replaceChildren(listProblem(doc, text, opts.retry));
  };
  return {
    el, say,
    get loaded() { return loaded; },
    ok() { loaded = true; said = ''; el.replaceChildren(); },
    failed(err) {
      if (isAbort(err) || opts.signal.aborted) return false;
      if (!loaded) opts.body?.replaceChildren();
      say(opts.words?.(errText(err)) ?? errText(err));
      return true;
    },
  };
}

/** The nearest ancestor that scrolls vertically. */
export function scrollerOf(el: Element | null): HTMLElement | null {
  const win = el?.ownerDocument.defaultView;
  for (let node = el?.parentElement ?? null; node && win; node = node.parentElement) {
    const overflow = win.getComputedStyle(node).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

/** The chosen motion level stands on the root (core/motion-level.ts); without one the system decides. */
function lowMotion(win: Window): boolean {
  const level = win.document.documentElement.dataset.motion;
  return level ? level === 'low' : !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** One line of a wheel that counts in lines, in pixels. */
const WHEEL_LINE_PX = 16;

/** A wheel event's vertical distance in pixels. */
export function wheelDelta(event: WheelEvent): number {
  return event.deltaY * (event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? (event.view?.innerHeight ?? 800) : 1);
}

/** Time constant of a forwarded wheel's glide: the distance left falls to 1/e every this many milliseconds. */
const WHEEL_GLIDE_MS = 36;
/**
 * The smallest wheel step that glides, in pixels: three lines, the least one notch of a mouse wheel scrolls at the
 * usual three lines a notch (Chromium on Windows sends 100 px for it). A touchpad or a fine-stepped wheel sends smaller
 * steps every frame, and those already move the scroller evenly. Eased, the scroller would run behind them by
 * e^-k / (1 - e^-k) steps with k = 16 / WHEEL_GLIDE_MS, 1.8 steps at one step per 16 ms frame, and would go on moving
 * after the fingers stop.
 */
const WHEEL_NOTCH_PX = 3 * WHEEL_LINE_PX;
const glides = new WeakMap<HTMLElement, { to: number; at: number; frame: number; wrote: number }>();
/**
 * Scrolls `target` by a wheel turned over something on top of it or beside it (a floating box, a header): the same
 * distance, eased for a step of WHEEL_NOTCH_PX or more and at once for a smaller one. Steps that come while it glides
 * extend where it is going. Ctrl with the wheel (zooming) and a wheel turned sideways are left to the browser; any other
 * change to `target.scrollTop` meanwhile (its scrollbar, a key, the page putting it back where it was) ends the glide.
 */
export function wheelInto(target: HTMLElement, event: WheelEvent): void {
  if (event.ctrlKey || !event.deltaY) return;
  event.preventDefault();
  const win = target.ownerDocument.defaultView;
  const max = target.scrollHeight - target.clientHeight;
  const pixels = wheelDelta(event);
  if (!win || lowMotion(win)) { target.scrollBy({ top: pixels }); return; }
  let glide = glides.get(target);
  if (!glide) { glide = { to: 0, at: 0, frame: 0, wrote: 0 }; glides.set(target, glide); }
  const g = glide;
  if (Math.abs(pixels) < WHEEL_NOTCH_PX) {
    const from = target.scrollTop;
    target.scrollTop = from + pixels;
    // a glide under way keeps the distance it has left
    if (g.frame && Math.abs(from - g.wrote) <= 1) {
      const moved = target.scrollTop - from;
      g.at += moved;
      g.to = Math.max(0, Math.min(max, g.to + moved));
      g.wrote = target.scrollTop;
    }
    return;
  }
  // the scroller moved some other way since (its own wheel, its scrollbar): go on from where it is
  if (!g.frame) g.at = g.to = target.scrollTop;
  g.to = Math.max(0, Math.min(max, g.to + pixels));
  if (g.frame) return;
  g.wrote = target.scrollTop;
  let last = win.performance.now();
  const step = (now: number) => {
    // moved some other way since the last frame: that wins
    if (Math.abs(target.scrollTop - g.wrote) > 1) { g.frame = 0; return; }
    const left = g.to - g.at;
    // a frame's time is when the frame began, which can be before the wheel's handler ran
    g.at += left * (1 - Math.exp(-Math.max(0, now - last) / WHEEL_GLIDE_MS));
    last = now;
    if (Math.abs(g.to - g.at) < .5) g.at = g.to;
    target.scrollTop = g.at;
    g.wrote = target.scrollTop;
    g.frame = g.at === g.to ? 0 : win.requestAnimationFrame(step);
  };
  g.frame = win.requestAnimationFrame(step);
}

export function problemPopover(doc: Document, signal: AbortSignal): ProblemPopover {
  if (signal.aborted) return { show() {}, hide() {}, open: false };
  let pagePopovers = popovers.get(doc);
  if (!pagePopovers) { pagePopovers = new WeakMap(); popovers.set(doc, pagePopovers); }
  const existing = pagePopovers.get(signal);
  if (existing) return existing;
  // most pages never show one: its box and its listeners come with the first
  let built: ProblemPopover | undefined;
  const result: ProblemPopover = {
    show(anchor, text, tone) { if (!signal.aborted) (built ??= buildPopover(doc, signal)).show(anchor, text, tone); },
    hide() { built?.hide(); },
    get open() { return !!built?.open; },
  };
  pagePopovers.set(signal, result);
  return result;
}

function buildPopover(doc: Document, signal: AbortSignal): ProblemPopover {
  const win = doc.defaultView!;
  const box = doc.createElement('div'); box.className = 'extension-problem hidden';
  doc.body.append(box);
  signal.addEventListener('abort', () => box.remove(), { once: true });
  let anchor: Element | null = null, find: (() => Element | null | undefined) | null = null;
  let leaving: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener('abort', () => clearTimeout(leaving), { once: true });
  const hide = () => { clearTimeout(leaving); box.classList.add('hidden'); anchor = find = null; };
  const leave = () => { clearTimeout(leaving); if (box.classList.contains('is-done')) leaving = setTimeout(hide, DONE_MS); };
  box.addEventListener('pointerenter', () => clearTimeout(leaving), { signal });
  box.addEventListener('pointerleave', leave, { signal });
  const place = () => {
    if (find && !anchor?.isConnected) anchor = find() ?? null;
    if (!problemAnchorVisible(anchor)) { hide(); return; }
    const target = anchor.getBoundingClientRect(), view = doc.documentElement;
    const edges = contentEdges(anchor);
    let minLeft = Math.max(8, edges?.left ?? 0), maxRight = Math.min(view.clientWidth - 8, edges?.right ?? Infinity);
    // a pane of the page, inside which it stays as well
    const pane = anchor.closest<HTMLElement>('.world-catalog-scroll, .connection-detail, .connection-index');
    const bounds = pane?.getBoundingClientRect();
    if (pane && bounds?.width) {
      const style = win.getComputedStyle(pane), left = bounds.left + pane.clientLeft;
      minLeft = Math.max(minLeft, left + Math.max(8, parseFloat(style.paddingLeft) || 0));
      maxRight = Math.min(maxRight, left + (pane.clientWidth || bounds.width) - Math.max(8, parseFloat(style.paddingRight) || 0));
    }
    box.style.setProperty('--problem-available-width', `${Math.max(0, maxRight - minLeft)}px`);
    const tip = box.getBoundingClientRect();
    const below = target.bottom + 10, above = target.top - tip.height - 10;
    const flip = below + tip.height > view.clientHeight - 8 && above > 8;
    const left = Math.max(minLeft, Math.min(target.right - tip.width + 12, maxRight - tip.width));
    box.classList.toggle('is-above', flip);
    box.style.top = `${Math.max(8, Math.min(flip ? above : below, view.clientHeight - tip.height - 8))}px`; box.style.left = `${left}px`;
    box.style.setProperty('--problem-arrow', `${Math.max(14, Math.min(tip.width - 14, target.left + target.width / 2 - left))}px`);
  };
  box.addEventListener('wheel', event => {
    const message = (event.target as Element).closest('.extension-problem-text');
    if (message && message.scrollHeight > message.clientHeight) return;
    const target = scrollerOf(anchor);
    if (target) wheelInto(target, event);
  }, { passive: false, signal });
  doc.addEventListener('pointerdown', event => { if (anchor && !box.contains(event.target as Node)) hide(); }, { signal });
  doc.addEventListener('click', event => { if (anchor?.contains(event.target as Node)) hide(); }, { capture: true, signal });
  // closes this alone, not the window under it, which leaves a key already taken (modal.ts)
  doc.addEventListener('keydown', event => { if (event.key !== 'Escape' || !anchor) return; if (!box.classList.contains('is-done')) event.preventDefault(); hide(); }, { capture: true, signal });
  doc.addEventListener('scroll', () => { if (anchor) place(); }, { capture: true, passive: true, signal });
  win.addEventListener('resize', () => { if (anchor) place(); }, { signal });
  const observer = new win.MutationObserver(records => {
    if (anchor && records.some(record => !box.contains(record.target) && (record.type === 'childList' || (record.target as Element).contains(anchor)))) place();
  });
  observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'inert', 'open', 'class', 'style', 'data-view'] });
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  return {
    hide,
    get open() { return !!anchor; },
    show(target, text, tone = 'bad') {
      clearTimeout(leaving);
      const done = tone === 'ok';
      box.setAttribute('role', done ? 'status' : 'alert'); box.classList.toggle('is-done', done);
      const close = doc.createElement('button'); close.type = 'button'; close.className = 'extension-problem-close';
      close.setAttribute('aria-label', S.dismiss); close.append(icon(doc, 'close'));
      close.addEventListener('click', hide, { signal });
      const message = doc.createElement('span'); message.className = 'extension-problem-text'; message.textContent = done ? text : readable(text);
      box.replaceChildren(icon(doc, done ? 'check' : 'alert', 'icon extension-problem-mark'), message, close);
      if (typeof target === 'function') { find = target; anchor = target() ?? null; } else { find = null; anchor = target; }
      box.classList.remove('hidden'); place();
      if (!anchor) return;
      if (done) leave();
      if (lowMotion(win)) return;
      box.animate?.([{ opacity: 0, transform: 'translateY(-4px) scale(.98)' }, { opacity: 1, transform: 'none' }], { duration: 150, easing: 'cubic-bezier(.32,.72,0,1)' });
      if (done) return;
      anchor.animate?.([0, -5, 5, -3, 2, 0].map(x => ({ transform: `translateX(${x}px)` })), { duration: 280, easing: 'cubic-bezier(.32,.72,0,1)' });
    },
  };
}
