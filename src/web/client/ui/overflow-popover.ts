import { contentEdges } from './content-edges.ts';
import { PLACE_EDGE } from './place.ts';
import { dismissable, placeNear } from './popover.ts';

/** What a popup leaves free beside its trigger: its gap and its distance from the window's edge. */
const PLACE_ROOM = 14;

/** The widest an overflow popup gets. */
const MAX_WIDTH = 360;

/** Lines an overflow popup up with its trigger's end, as tall as the larger room above or below it. */
export function placeOverflowPopover(pop: HTMLElement, anchor: HTMLElement): void {
  const view = pop.ownerDocument.defaultView!;
  const trigger = anchor.getBoundingClientRect();
  const edges = contentEdges(anchor) ?? { left: PLACE_EDGE, right: view.innerWidth - PLACE_EDGE };
  pop.style.maxWidth = `${Math.max(0, Math.min(MAX_WIDTH, edges.right - edges.left))}px`;
  const below = Math.max(0, view.innerHeight - trigger.bottom - PLACE_ROOM);
  const above = Math.max(0, trigger.top - PLACE_ROOM);
  pop.style.maxHeight = Math.max(below, above) + 'px';
  const placeAbove = pop.scrollHeight > below && above > below;
  pop.style.maxHeight = (placeAbove ? above : below) + 'px';
  placeNear(pop, anchor, { side: placeAbove ? 'above' : 'below', align: 'end' });
}

export interface OverflowPopover {
  show(): void;
  hide(): void;
  /**
   * Runs `rebuild`, which refills the trigger's row and the popup and returns whether anything overflows; the popup
   * then ends open or closed as before, at the same scroll position. `refocus` puts focus back in between, while an
   * open popup's contents can take it (focusing the trigger opens the popup).
   */
  refill(rebuild: () => boolean, refocus: (overflow: boolean) => void): void;
}

/**
 * Opens `pop` on hover, focus or a click on `trigger`, and closes it 180 ms after the pointer leaves `parts` with focus
 * outside them, when focus leaves them, on a press outside them and on Escape. `parts` are the elements pointer and
 * focus move between without closing it.
 */
export function overflowPopover(opts: {
  trigger: HTMLElement;
  pop: HTMLElement;
  parts: readonly HTMLElement[];
  signal: AbortSignal;
}): OverflowPopover {
  const { trigger, pop, parts, signal } = opts;
  const doc = pop.ownerDocument;
  const inside = (node: Node | null): boolean => parts.some(part => part.contains(node));
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  const hide = (): void => {
    clearTimeout(hideTimer);
    pop.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  };
  const show = (): void => {
    clearTimeout(hideTimer);
    pop.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    placeOverflowPopover(pop, trigger);
  };
  const hideSoon = (): void => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (!inside(doc.activeElement)) hide(); }, 180);
  };
  for (const part of parts) {
    part.addEventListener('mouseenter', show, { signal });
    part.addEventListener('mouseleave', hideSoon, { signal });
    part.addEventListener('focusin', show, { signal });
    part.addEventListener('focusout', event => { if (!inside(event.relatedTarget as Node | null)) hide(); }, { signal });
  }
  trigger.addEventListener('click', show, { signal });
  dismissable(doc, signal, {
    box: () => (pop.hidden ? null : pop), trigger: () => trigger, close: hide,
    follow: () => placeOverflowPopover(pop, trigger),
  });
  signal.addEventListener('abort', () => clearTimeout(hideTimer), { once: true });
  return {
    show,
    hide,
    refill(rebuild, refocus) {
      const wasOpen = !pop.hidden;
      const scrollTop = pop.scrollTop;
      const overflow = rebuild();
      if (wasOpen && overflow) show();
      refocus(overflow);
      if (!wasOpen || !overflow) hide();
      pop.scrollTop = scrollTop;
    },
  };
}
