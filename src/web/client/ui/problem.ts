/**
 * An operation's outcome, shown in a popover beside the control that started it. An error shakes the
 * control and stays until dismissed; a success goes by itself after DONE_MS. The popover follows the control
 * while the page scrolls, and long messages scroll inside it. One popover per page; a new one replaces the last.
 */
import { icon } from './icons.ts';
import { S as UI } from './strings.ts';
import type { WebUi } from '../../shared/client-panel.ts';

export type Tone = 'ok' | 'bad';
/** How long a success stays. */
export const DONE_MS = 4000;
export interface ProblemPopover { show(anchor: Element, text: string, tone?: Tone): void; hide(): void }

/** The nearest ancestor that scrolls vertically. */
export function scrollerOf(el: Element | null): HTMLElement | null {
  const win = el?.ownerDocument.defaultView;
  for (let node = el?.parentElement ?? null; node && win; node = node.parentElement) {
    const overflow = win.getComputedStyle(node).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

/** A wheel event's vertical distance in pixels. */
export function wheelDelta(event: WheelEvent): number {
  return event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (event.view?.innerHeight ?? 800) : 1);
}

export function problemPopover(doc: Document, signal: AbortSignal): ProblemPopover {
  const win = doc.defaultView!;
  const box = doc.createElement('div'); box.className = 'u-tip extension-problem hidden';
  doc.body.append(box);
  signal.addEventListener('abort', () => box.remove(), { once: true });
  let anchor: Element | null = null;
  let leaving: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener('abort', () => clearTimeout(leaving), { once: true });
  const hide = () => { clearTimeout(leaving); box.classList.add('hidden'); anchor = null; };
  const place = () => {
    if (!anchor?.isConnected) { hide(); return; }
    const target = anchor.getBoundingClientRect(), tip = box.getBoundingClientRect(), view = doc.documentElement;
    const below = target.bottom + 10, above = target.top - tip.height - 10;
    const flip = below + tip.height > view.clientHeight - 8 && above > 8;
    const left = Math.max(8, Math.min(target.right - tip.width + 12, view.clientWidth - tip.width - 8));
    box.classList.toggle('is-above', flip);
    box.style.top = `${Math.max(8, Math.min(flip ? above : below, view.clientHeight - tip.height - 8))}px`; box.style.left = `${left}px`;
    box.style.setProperty('--problem-arrow', `${Math.max(14, Math.min(tip.width - 14, target.left + target.width / 2 - left))}px`);
  };
  box.addEventListener('wheel', event => {
    const message = (event.target as Element).closest('.extension-problem-text');
    if (message && message.scrollHeight > message.clientHeight) return;
    const target = scrollerOf(anchor);
    if (target) { event.preventDefault(); target.scrollBy({ top: wheelDelta(event) }); }
  }, { passive: false, signal });
  doc.addEventListener('pointerdown', event => { if (anchor && !box.contains(event.target as Node) && !anchor.contains(event.target as Node)) hide(); }, { signal });
  doc.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); }, { signal });
  doc.addEventListener('scroll', () => { if (anchor) place(); }, { capture: true, passive: true, signal });
  win.addEventListener('resize', () => { if (anchor) place(); }, { signal });
  return {
    hide,
    show(target, text, tone = 'bad') {
      clearTimeout(leaving);
      const done = tone === 'ok';
      box.setAttribute('role', done ? 'status' : 'alert'); box.classList.toggle('is-done', done);
      const close = doc.createElement('button'); close.type = 'button'; close.className = 'extension-problem-close';
      close.setAttribute('aria-label', UI.close); close.append(icon(doc, 'close'));
      close.addEventListener('click', hide, { signal });
      const message = doc.createElement('span'); message.className = 'extension-problem-text'; message.textContent = text;
      box.replaceChildren(icon(doc, done ? 'check' : 'alert', 'icon extension-problem-mark'), message, close);
      anchor = target; box.classList.remove('hidden'); place();
      box.animate?.([{ opacity: 0, transform: 'translateY(-4px) scale(.98)' }, { opacity: 1, transform: 'none' }], { duration: 130, easing: 'ease-out' });
      if (done) { leaving = setTimeout(hide, DONE_MS); return; }
      target.animate?.([0, -5, 5, -3, 2, 0].map(x => ({ transform: `translateX(${x}px)` })), { duration: 290, easing: 'ease-out' });
    },
  };
}

/**
 * The outcome of an operation a control started, an error unless `tone` says otherwise: in the popover beside
 * the control while it shows on screen, otherwise as a toast. A new one replaces the last.
 */
export function actionProblem(ui: Pick<WebUi, 'toast'>, doc: Document, signal: AbortSignal): (anchor: Element | null | undefined, text: string, tone?: Tone) => void {
  const popup = problemPopover(doc, signal);
  let notification: { dispose(): void } | undefined;
  signal.addEventListener('abort', () => notification?.dispose(), { once: true });
  return (anchor, text, tone = 'bad') => {
    if (signal.aborted) return;
    notification?.dispose(); notification = undefined;
    const rect = anchor?.getBoundingClientRect();
    const scroller = anchor ? scrollerOf(anchor)?.getBoundingClientRect() : null;
    if (problemAnchorVisible(anchor) && rect && rect.bottom > Math.max(0, scroller?.top ?? 0)
      && rect.top < Math.min(doc.documentElement.clientHeight, scroller?.bottom ?? Infinity)) popup.show(anchor, text, tone);
    else { popup.hide(); notification = ui.toast(text, tone); }
  };
}

/** A control can stay mounted while its page, drawer or disclosure is hidden. */
function problemAnchorVisible(anchor: Element | null | undefined): anchor is Element {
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

/** A failed read, shown where its list would be, with a button that reads again; a retry never repeats a change. */
export function listProblem(doc: Document, text: string, label: string, retry: () => Promise<unknown>): HTMLElement {
  const box = doc.createElement('div'); box.className = 'list-problem'; box.setAttribute('role', 'status');
  const message = doc.createElement('span'); message.textContent = text;
  const button = doc.createElement('button'); button.type = 'button'; button.className = 'btn secondary sm'; button.textContent = label;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await retry(); }
    catch (error) { message.textContent = error instanceof Error ? error.message : String(error); }
    finally { button.disabled = false; }
  });
  box.append(message, button); return box;
}
