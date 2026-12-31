/**
 * Hover hints. A plain `title` would bring up the system's own tooltip; instead the hint moves to
 * `data-tip` the first time the pointer reaches it and shows a moment later in the console's box
 * (`.u-tip`): under the element, or above it when there is no room below. A title set again later
 * replaces the hint at once, also while it shows. Keyboard focus shows the hint too, and so does a tap on something
 * that is not itself a control.
 *
 * A hint has one of two forms in the same box: text alone (`title`), or a heading over an explanation (`explain`).
 * An explanation may hold links; the pointer can then move into the box.
 */
import { placeNear } from './popover.ts';
import { scrollerOf, wheelInto } from './problem.ts';
import { hideTip, showTip } from './tip.ts';

const DELAY_MS = 450;
/** How long a hint with links waits for the pointer to cross from its element into the box. */
const CROSS_MS = 150;
const LINK = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;

/** The headings and the texts with their links, by element; `data-tip` holds the plain text. */
const explained = new WeakMap<Element, { heading: string; text: string }>();

/** The text of an explanation with its links as plain words. */
export const plainHint = (text: string): string => text.replace(LINK, '$1');

/** Gives `el` a hint of `text` under `heading` ('' for none). `[words](https://…)` in the text becomes a link. */
export function explain(el: HTMLElement, heading: string, text: string): void {
  const plain = plainHint(text);
  el.removeAttribute('title');
  el.dataset.tip = plain;
  el.setAttribute('aria-description', plain);
  explained.set(el, { heading, text });
}

/** What each element was given for a screen reader from its hint, to change with it. */
const told = new WeakMap<Element, 'aria-label' | 'aria-description'>();

/** Moves the element's title into `data-tip`, keeping what it told a screen reader; returns the hint. */
function takeTitle(el: HTMLElement): string {
  const title = el.getAttribute('title');
  if (title !== null) {
    el.removeAttribute('title');
    explained.delete(el);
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
  let crossing = 0;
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

  const hide = (now = false): void => { win.clearTimeout(timer); win.clearTimeout(crossing); current = null; hideTip(box, now); };
  const hideNow = (): void => hide(true);
  const fill = (el: HTMLElement, plain: string): void => {
    const told = explained.get(el);
    box.classList.remove('has-links');
    if (!told) { box.textContent = plain; return; }
    const body = doc.createElement('span');
    let last = 0;
    for (const match of told.text.matchAll(LINK)) {
      const link = doc.createElement('a');
      link.textContent = match[1]; link.href = match[2]; link.target = '_blank'; link.rel = 'noopener noreferrer';
      body.append(told.text.slice(last, match.index), link);
      last = match.index! + match[0].length;
    }
    body.append(told.text.slice(last));
    box.classList.toggle('has-links', last > 0);
    box.replaceChildren(body);
    if (told.heading) { const heading = doc.createElement('b'); heading.textContent = told.heading; box.prepend(heading); }
  };
  /** The pointer left the element: a box with links stays long enough to be reached. */
  const leave = (): void => {
    if (!box.classList.contains('has-links') || box.classList.contains('hidden')) { hide(); return; }
    win.clearTimeout(crossing);
    crossing = win.setTimeout(hide, CROSS_MS);
  };
  const show = (el: HTMLElement, text: string): void => {
    if (!el.isConnected) return;
    win.clearTimeout(crossing);
    current = el;
    fill(el, text);
    showTip(box);
    placeNear(box, el, { align: 'center' });
  };

  doc.addEventListener('pointerover', (event) => {
    if (box.contains(event.target as Node)) { win.clearTimeout(crossing); return; }
    const el = (event.target as Element).closest?.<HTMLElement>('[title], [data-tip]');
    if (el && el === current) { win.clearTimeout(crossing); return; }
    if (!el && current) { leave(); return; }
    hide();
    if (!el || el instanceof HTMLIFrameElement) return;
    const text = takeTitle(el);
    if (!text) return;
    current = el;
    timer = win.setTimeout(() => show(el, el.dataset.tip ?? text), DELAY_MS);
  }, { signal });
  doc.addEventListener('pointerout', (event) => {
    if (current && !current.contains(event.relatedTarget as Node | null)) leave();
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
  doc.addEventListener('pointerdown', (event) => { if (!box.contains(event.target as Node)) hideNow(); }, { capture: true, signal });
  doc.addEventListener('keydown', hideNow, { capture: true, signal });
  // The wheel over a box with links scrolls the page under it.
  doc.addEventListener('wheel', (event) => {
    const under = box.contains(event.target as Node) ? scrollerOf(current) : null;
    hideNow();
    if (under) wheelInto(under, event);
  }, { capture: true, passive: false, signal });
  doc.addEventListener('scroll', hideNow, { capture: true, passive: true, signal });
  win.addEventListener('blur', hideNow, { signal });
  // A tapped hint has no pointer to leave it: another page takes it away.
  win.addEventListener('hashchange', hideNow, { signal });
  signal.addEventListener('abort', () => { win.clearTimeout(timer); win.clearTimeout(crossing); retold.disconnect(); box.remove(); }, { once: true });
}
