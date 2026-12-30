/**
 * Hover hints. A plain `title` would bring up the system's own tooltip; instead the hint moves to
 * `data-tip` the first time the pointer reaches it and shows a moment later in the console's box
 * (`.u-tip`): under the element, or above it when there is no room below. A title set again later
 * replaces the hint at once, also while it shows. Keyboard focus shows the hint too, and so does a tap on something
 * that is not itself a control.
 */
import { placeNear } from './popover.ts';
import { hideTip, showTip } from './tip.ts';

const DELAY_MS = 450;

/** What each element was given for a screen reader from its hint, to change with it. */
const told = new WeakMap<Element, 'aria-label' | 'aria-description'>();

/** Moves the element's title into `data-tip`, keeping what it told a screen reader; returns the hint. */
function takeTitle(el: HTMLElement): string {
  const title = el.getAttribute('title');
  if (title !== null) {
    el.removeAttribute('title');
    if (title) {
      el.dataset.tip = title;
      // A title named an element with nothing else to name it, and described one that had.
      const own = told.get(el);
      const attribute = own ?? (!el.hasAttribute('aria-label') && !el.textContent?.trim() ? 'aria-label' : 'aria-description');
      if (attribute === 'aria-description' && el.getAttribute('aria-label') === title) { if (own) el.removeAttribute(attribute); }
      else if (own || !el.hasAttribute(attribute)) { el.setAttribute(attribute, title); told.set(el, attribute); }
    } else {
      delete el.dataset.tip;
      const own = told.get(el);
      if (own) { el.removeAttribute(own); told.delete(el); }
    }
  }
  return el.dataset.tip ?? '';
}

export function mountHoverHints(doc: Document, signal: AbortSignal): void {
  const win = doc.defaultView!;
  const box = doc.createElement('div');
  box.className = 'u-tip hover-hint hidden';
  box.setAttribute('aria-hidden', 'true');
  doc.body.append(box);
  let current: HTMLElement | null = null;
  let timer = 0;
  // An element whose hint was taken once is watched: its title set again would bring the system's tooltip back.
  const retold = new win.MutationObserver((changes) => {
    for (const { target } of changes) {
      const el = target as HTMLElement;
      if (el.dataset.tip === undefined || !el.hasAttribute('title')) continue;
      const text = takeTitle(el);
      if (el !== current || box.classList.contains('hidden') || text === box.textContent) continue;
      if (text) show(el, text); else hide();
    }
  });
  retold.observe(doc.documentElement, { attributes: true, attributeFilter: ['title'], subtree: true });

  const hide = (now = false): void => { win.clearTimeout(timer); current = null; hideTip(box, now); };
  const hideNow = (): void => hide(true);
  const show = (el: HTMLElement, text: string): void => {
    if (!el.isConnected) return;
    current = el;
    box.textContent = text;
    showTip(box);
    placeNear(box, el, { align: 'center' });
  };

  doc.addEventListener('pointerover', (event) => {
    const el = (event.target as Element).closest?.<HTMLElement>('[title], [data-tip]');
    if (el === current) return;
    hide();
    if (!el || el instanceof HTMLIFrameElement) return;
    const text = takeTitle(el);
    if (!text) return;
    current = el;
    timer = win.setTimeout(() => show(el, el.dataset.tip ?? text), DELAY_MS);
  }, { signal });
  doc.addEventListener('pointerout', (event) => {
    if (current && !current.contains(event.relatedTarget as Node | null)) hide();
  }, { signal });
  doc.addEventListener('focusin', (event) => {
    const el = event.target as HTMLElement;
    if (!el.matches('[title], [data-tip]') || !el.matches(':focus-visible')) return;
    const text = takeTitle(el);
    if (text) { win.clearTimeout(timer); show(el, text); }
  }, { signal });
  doc.addEventListener('focusout', () => hide(), { signal });
  doc.addEventListener('click', (event) => {
    if ((event as PointerEvent).pointerType !== 'touch') return;
    const el = (event.target as Element).closest?.<HTMLElement>('[title], [data-tip]');
    if (!el || (event.target as Element).closest('a, button, input, select, textarea, summary, label')) return;
    const text = takeTitle(el);
    if (text) { win.clearTimeout(timer); show(el, text); }
  }, { signal });
  for (const type of ['pointerdown', 'keydown', 'wheel'] as const) doc.addEventListener(type, hideNow, { capture: true, signal });
  doc.addEventListener('scroll', hideNow, { capture: true, passive: true, signal });
  win.addEventListener('blur', hideNow, { signal });
  // A tapped hint has no pointer to leave it: another page takes it away.
  win.addEventListener('hashchange', hideNow, { signal });
  signal.addEventListener('abort', () => { win.clearTimeout(timer); retold.disconnect(); box.remove(); }, { once: true });
}
