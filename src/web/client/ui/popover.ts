/**
 * What every popup that opens from a control shares: how it goes away. A press outside it and its control, Escape (the
 * focus going back to the control if it was in the popup), and, unless `follow` keeps it in place, a scroll of
 * the page or a new window size. Where it goes is `placeNear`.
 */
import { contentEdges } from './content-edges.ts';
import { placeBox, type PlaceOptions, type PlaceSide } from './place.ts';

/** Places `box` beside `anchor`, between the sides of the page's content or of the dialog `anchor` is in. */
export function placeNear(box: HTMLElement, anchor: Element, opts: PlaceOptions = {}): PlaceSide {
  return placeBox(box, anchor, { within: contentEdges(anchor), ...opts });
}

/**
 * Where a popup with a grid to press stands (the calendar, the colour picker): beside `anchor`, or in a window no wider
 * than a phone along the bottom edge at full width, over a shade that closes it. The press on the shade ends there; it
 * does not reach the page under it.
 */
export function popupPlace(box: HTMLElement, anchor: Element, close: () => void, opts?: PlaceOptions): { place(): void; remove(): void } {
  const doc = box.ownerDocument;
  const shade = doc.createElement('div');
  shade.className = SHADE;
  shade.addEventListener('click', close);
  return {
    place() {
      const sheet = !!doc.defaultView!.matchMedia?.('(max-width: 720px)').matches;
      box.classList.toggle('is-sheet', sheet);
      if (sheet) {
        box.style.left = box.style.top = '';
        if (!shade.isConnected) box.before(shade);
      } else { shade.remove(); placeNear(box, anchor, opts); }
    },
    remove() { shade.remove(); box.remove(); },
  };
}
const SHADE = 'sheet-shade';

export function dismissable(doc: Document, signal: AbortSignal, opts: {
  /** The open popup, null while closed. */
  box(): HTMLElement | null;
  /** The control it belongs to; a press on it is left to it. */
  trigger(): HTMLElement | null;
  close(): void;
  /** Places the popup again after a scroll or a new window size, instead of closing it. */
  follow?(): void;
}): void {
  const { box, trigger, close, follow } = opts;
  const inside = (node: EventTarget | null): boolean => !!box()?.contains(node as Node) || !!trigger()?.contains(node as Node)
    || !!(node as Element | null)?.classList?.contains(SHADE);
  const moved = follow ?? close;
  doc.addEventListener('pointerdown', (event) => { if (box() && !inside(event.target)) close(); }, { capture: true, signal });
  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !box()) return;
    event.preventDefault();
    if (inside(doc.activeElement)) trigger()?.focus({ preventScroll: true });
    close();
  }, { signal });
  doc.addEventListener('scroll', (event) => { if (box() && !box()!.contains(event.target as Node)) moved(); }, { capture: true, passive: true, signal });
  doc.defaultView!.addEventListener('resize', () => { if (box()) moved(); }, { signal });
}
