/**
 * A row that scrolls sideways and is turned a view at a time: the market's categories, a package's tags and pictures. A
 * turn ends with a whole item at the row's edge.
 */
import { motionLevel } from '../core/motion.ts';
import { icon } from './icons.ts';
import { S } from './strings.ts';

export interface StripOptions {
  signal: AbortSignal;
  /** Hears whether there is more to each side. */
  ends(back: boolean, forward: boolean): void;
  /** Pixels at each end where the row fades, which an item there keeps clear of. */
  inset?: number;
}

/** Turns `row`, whose items are its children. `paint()` is for a change of the items that keeps the row's own size. */
export function strip(row: HTMLElement, { signal, ends, inset = 0 }: StripOptions): { paint(): void; turn(dir: -1 | 1): void } {
  const win = row.ownerDocument.defaultView!;
  const most = () => row.scrollWidth - row.clientWidth;
  /** Where the row is scrolled to for each item to stand at its start. */
  const starts = (all: readonly Element[]) => {
    const from = row.getBoundingClientRect().left + parseFloat(win.getComputedStyle(row).paddingLeft || '0') + inset - row.scrollLeft;
    return all.map(item => item.getBoundingClientRect().left - from);
  };
  const go = (left: number) => row.scrollTo({ left: Math.max(0, Math.min(left, most())), behavior: motionLevel(win) === 'low' ? 'auto' : 'smooth' });
  function turn(dir: -1 | 1) {
    const all = [...row.children], at = starts(all), now = row.scrollLeft, css = win.getComputedStyle(row);
    const view = row.clientWidth - parseFloat(css.paddingLeft || '0') - parseFloat(css.paddingRight || '0') - 2 * inset;
    if (dir > 0) {
      // the first one not wholly in view, or the next one when that is wider than the view
      const next = at.findIndex((left, i) => left > now + 1 && left + all[i]!.getBoundingClientRect().width > now + view + 1);
      go(next < 0 ? most() : at[next]!);
    } else {
      const before = at.filter(left => left < now - 1);
      go(before.find(left => left >= now - view - 1) ?? before.at(-1) ?? 0);
    }
  }
  const paint = () => ends(row.scrollLeft > 3, row.scrollLeft < most() - 3);
  row.addEventListener('scroll', paint, { passive: true, signal });
  // its first report comes once the row is laid out, a hidden one's when it shows
  if (win.ResizeObserver) {
    const size = new win.ResizeObserver(paint);
    size.observe(row);
    signal.addEventListener('abort', () => size.disconnect(), { once: true });
  } else win.requestAnimationFrame(paint);
  return { paint, turn };
}

/** 一根翻页竖条，`dir` 是方向；翻不动时设 `disabled`(样式里看不见)。 */
function edgeArrow(doc: Document, signal: AbortSignal, dir: -1 | 1, run: () => void): HTMLButtonElement {
  const label = dir < 0 ? S.prevPage : S.nextPage;
  const button = doc.createElement('button'); button.type = 'button'; button.className = `edge-arrow ${dir < 0 ? 'is-prev' : 'is-next'}`;
  button.setAttribute('aria-label', label); button.title = label;
  button.append(icon(doc, dir < 0 ? 'chevron-left' : 'chevron-right'));
  button.addEventListener('click', run, { signal });
  return button;
}

/**
 * `row` 两头的一对翻页竖条，放进 `bar`(它是定位容器):点了翻一屏，停在完整的一格上，滚到头的那一边收起；
 * `bar` 的 `can-prev`、`can-next` 说哪边还有(`.extension-strip` 拿它做两头渐隐，渐隐的宽度是 `inset`)。`row` 的内容变了
 * 而大小没变时调 `paint`。
 */
export function edgeArrows(row: HTMLElement, bar: HTMLElement, signal: AbortSignal, inset = 0): { paint(): void } {
  const doc = row.ownerDocument;
  const { paint, turn } = strip(row, { signal, inset, ends: (back, forward) => {
    prev.disabled = !back; next.disabled = !forward;
    bar.classList.toggle('can-prev', back); bar.classList.toggle('can-next', forward);
  } });
  const prev = edgeArrow(doc, signal, -1, () => turn(-1)), next = edgeArrow(doc, signal, 1, () => turn(1));
  bar.append(prev, next);
  return { paint };
}
