/** The left and right edges that whatever pops up beside a control stays between. */
export interface Edges { left: number; right: number }

/** What a page scrolls in keeps this much free on both sides for its scrollbar (`scrollbar-gutter`, public/styles.css). */
const SCROLLBAR = 10;
/** A dialog's edge stays at least this far from what pops up in it. */
const CARD_EDGE = 8;

/**
 * The content column of the page `anchor` is on, the same one on every page (`--content-width`
 * and `--page-gutter`), or the inside of the dialog it is in; undefined for a control of neither, as in the rail.
 */
export function contentEdges(anchor: Element): Edges | undefined {
  const area = anchor.closest<HTMLElement>('.modalcard, .featureslot, .panelslot, .providerchrome');
  if (!area) return undefined;
  const { left, width } = area.getBoundingClientRect(), style = anchor.ownerDocument.defaultView!.getComputedStyle(area);
  const px = (property: string): number => parseFloat(style.getPropertyValue(property)) || 0;
  if (area.matches('.modalcard')) {
    const inner = left + area.clientLeft;
    return { left: inner + Math.max(CARD_EDGE, px('padding-left')), right: inner + area.clientWidth - Math.max(CARD_EDGE, px('padding-right')) };
  }
  const side = Math.max(px('--page-gutter') + SCROLLBAR, (width - (px('--content-width') || width)) / 2);
  return { left: left + side, right: left + width - side };
}
