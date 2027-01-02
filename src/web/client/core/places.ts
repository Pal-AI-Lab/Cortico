/**
 * Where the user was in a scroller, kept for this window session (sessionStorage): across it being hidden and shown, or made
 * anew when its page opens again.
 */
const SCROLL_KEY = 'cortico.places.scroll.v1';
/** How long a kept scroll waits for the content it needs (a list read from the network, drawn in stages). */
const AIM_MS = 4000;

function readMap(win: Window, key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(win.sessionStorage.getItem(key) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}
function writeEntry(win: Window, key: string, entry: string, value: unknown): void {
  try { win.sessionStorage.setItem(key, JSON.stringify({ ...readMap(win, key), [entry]: value })); } catch { /* Storage may be unavailable. */ }
}

export interface ScrollKeeper {
  /** Aim for the kept position again: the owner has just shown the scroller, or drawn what it scrolls. */
  restore(): void;
  /** The owner has put the scroller where it should be (a link to a part of the page): keep that, aim no more. */
  hold(): void;
}

export interface KeepScrollOptions {
  /** A box around the scroller whose controls move it (filters, a search): input there ends the wait too. */
  within?: HTMLElement;
  /**
   * Items that keep their identity while what is around them changes (cards by package): the position is kept as the
   * item at the top and how far it sits below the scroller's top, so content drawn in stages above it does not move it.
   */
  anchor?: { selector: string; key: (el: HTMLElement) => string | undefined };
}

interface KeptScroll { top: number; name?: string; offset?: number }

/**
 * Keeps `el`'s scroll under `key`. A scroller that is hidden forgets its position and one made anew starts at the top,
 * so the kept position comes back when the scroller shows again (seen by a ResizeObserver, or told by `restore`) and
 * again each time its content changes, for AIM_MS or until the user does something in it: a wheel, a press or a key (in
 * `within` too). From then on where it scrolls to is what is kept.
 */
export function keepScroll(el: HTMLElement, key: string, signal: AbortSignal, opts: KeepScrollOptions = {}): ScrollKeeper {
  const { within = el, anchor } = opts;
  const win = el.ownerDocument.defaultView!;
  const read = (): KeptScroll => {
    const value = readMap(win, SCROLL_KEY)[key] as Partial<KeptScroll> | undefined;
    return { top: Number(value?.top) || 0, ...typeof value?.name === 'string' ? { name: value.name, offset: Number(value.offset) || 0 } : {} };
  };
  let kept = read();
  let aiming = false;
  const shown = () => el.isConnected && !el.closest('[hidden]') && (el.checkVisibility?.() ?? true);
  const items = () => anchor ? [...el.querySelectorAll<HTMLElement>(anchor.selector)] : [];
  const aim = () => {
    if (!aiming || !shown()) return;
    const item = kept.name ? items().find(node => anchor!.key(node) === kept.name) : undefined;
    if (item) el.scrollTop += item.getBoundingClientRect().top - el.getBoundingClientRect().top - kept.offset!;
    else el.scrollTop = kept.top;
  };
  const record = () => {
    const top = el.getBoundingClientRect().top;
    const item = items().find(node => node.getBoundingClientRect().bottom > top);
    const name = item && anchor!.key(item);
    kept = { top: el.scrollTop, ...name ? { name, offset: item!.getBoundingClientRect().top - top } : {} };
    writeEntry(win, SCROLL_KEY, key, kept);
  };
  el.addEventListener('scroll', () => { if (!aiming && shown()) record(); }, { passive: true, signal });
  for (const type of ['wheel', 'pointerdown', 'touchstart', 'keydown']) within.addEventListener(type, () => { aiming = false; }, { passive: true, signal });
  let giveUp = 0;
  const restore = () => {
    aiming = kept.top > 0; aim();
    // Content that comes later than this is no reason to move a page the user may be reading (or scrolling by keys
    // pressed elsewhere) back to where it was.
    win.clearTimeout(giveUp); if (aiming) giveUp = win.setTimeout(() => { aiming = false; }, AIM_MS);
  };
  signal.addEventListener('abort', () => win.clearTimeout(giveUp), { once: true });
  const hold = () => { aiming = false; record(); };
  if (typeof win.ResizeObserver === 'function') {
    let visible = false;
    const size = new win.ResizeObserver(() => {
      const now = el.clientHeight > 0;
      if (now && !visible) restore(); else aim();
      visible = now;
    });
    size.observe(el);
    signal.addEventListener('abort', () => size.disconnect(), { once: true });
  }
  if (typeof win.MutationObserver === 'function') {
    const content = new win.MutationObserver(aim);
    content.observe(el, { childList: true, subtree: true });
    signal.addEventListener('abort', () => content.disconnect(), { once: true });
  }
  restore();
  return { restore, hold };
}
