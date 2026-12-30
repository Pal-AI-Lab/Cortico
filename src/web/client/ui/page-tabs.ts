/**
 * Page tabs switch between the views of one page; a choice among options inside a view stays `ui.segmented`.
 *
 * The line is the bar's `::after`, placed through `--tab-x` / `--tab-y` / `--tab-w`; the bar carries `data-line` while a
 * current label is laid out. It moves by transform alone, which keeps playing while the page behind the tab is being
 * built. `appear` reveals the line after a row change.
 * The tabs stand `--tab-gap` apart; a row they do not fit narrows the gap down to `MIN_GAP` before it wraps.
 * A page may append its own controls (a status line, a button) to `el` after the tabs.
 */

import { motionLevel, motionTiming } from '../core/motion.ts';
import { fitRow } from './fit-row.ts';

/** The gap between two tabs in pixels, with room to spare and at its narrowest. */
const GAP = 24;
const MIN_GAP = 16;

export interface PageTabItem {
  value: string;
  label: string;
}

export interface PageTabs {
  el: HTMLElement;
  setValue(value: string): void;
  /** With controls appended: `steps` the bar takes before it wraps, which is the last one, and the `parts` that move (fit-row.ts); `taken` is told each step. */
  giveWay(steps: number, parts: string, taken?: (step: number) => void): void;
}

export function pageTabs(
  doc: Document,
  signal: AbortSignal,
  items: readonly PageTabItem[],
  /**
   * `reselect`: a click on the current tab is reported too. `current`: what the current tab is to a screen reader, the
   * page shown (the default) or, for tabs that jump within a page (the market's categories), the place in it.
   */
  opts: { value?: string; reselect?: boolean; current?: 'page' | 'location'; onSelect?(value: string): void } = {},
): PageTabs {
  const el = doc.createElement('nav');
  el.className = 'pagetabs';
  const tabs: Array<{ value: string; btn: HTMLButtonElement; text: HTMLSpanElement }> = [];
  let current = opts.value ?? '';
  for (const item of items) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'pagetab';
    // the label at its current-tab size and weight, invisible, holds the width: a switch does not shift the bar
    btn.dataset.label = item.label;
    const text = doc.createElement('span');
    text.textContent = item.label;
    btn.appendChild(text);
    // the caller moves the highlight with setValue once the switch went through: a leave guard may refuse it
    btn.addEventListener('click', () => {
      if (current !== item.value || opts.reselect) opts.onSelect?.(item.value);
    }, { signal });
    el.appendChild(btn);
    tabs.push({ value: item.value, btn, text });
  }

  const view = doc.defaultView;
  let line: { x: number; y: number; width: number } | undefined;
  let glide: Animation | undefined;
  /** As wide a gap as lets everything in the bar share a row, between the two bounds. */
  const space = (): void => {
    const parts = [...el.children].filter((part): part is HTMLElement => (part as HTMLElement).offsetWidth > 0 && view?.getComputedStyle(part).position !== 'absolute');
    if (parts.length < 2) return;
    const widths = parts.reduce((sum, part) => sum + part.getBoundingClientRect().width, 0);
    const gap = Math.max(MIN_GAP, Math.min(GAP, Math.floor((el.clientWidth - widths) / (parts.length - 1))));
    if (el.style.getPropertyValue('--tab-gap') !== `${gap}px`) el.style.setProperty('--tab-gap', `${gap}px`);
  };
  /** Where the line is on screen, a running glide included. */
  const shown = (from: { x: number; width: number }): { x: number; width: number } => {
    if (glide?.playState !== 'running' || !view) return from;
    const at = new view.DOMMatrix(view.getComputedStyle(el, '::after').transform);
    return { x: at.e, width: from.width * at.a };
  };
  const place = (): void => {
    space();
    const text = tabs.find((t) => t.value === current)?.text;
    if (!text?.offsetWidth) {
      el.removeAttribute('data-line');
      line = undefined;
      return;
    }
    // the line stands 4px inside the label's two ends
    const next = { x: text.offsetLeft + 4, y: text.offsetTop + text.offsetHeight + 6, width: Math.max(0, text.offsetWidth - 8) };
    if (line && next.x === line.x && next.y === line.y && next.width === line.width) return;
    const changesRow = line && Math.abs(next.y - line.y) > 1;
    const from = line && !changesRow ? shown(line) : undefined;
    glide?.cancel();
    glide = undefined;
    el.setAttribute('data-line', '');
    // flushed, so consecutive row changes each reveal a new line
    if (changesRow) void el.offsetWidth;
    el.style.setProperty('--tab-x', next.x + 'px');
    el.style.setProperty('--tab-w', next.width + 'px');
    el.style.setProperty('--tab-y', next.y + 'px');
    if (changesRow) el.setAttribute('data-line', 'appear');
    else if (from && next.width && el.animate && motionLevel(view) !== 'low') {
      glide = el.animate([
        { transform: `translateX(${from.x}px) scaleX(${from.width / next.width})` },
        { transform: `translateX(${next.x}px) scaleX(1)` },
      ], { ...motionTiming(el, 'slow', 'out'), pseudoElement: '::after' });
    }
    line = next;
  };
  const paint = (): void => {
    for (const t of tabs) {
      const on = t.value === current;
      t.btn.classList.toggle('active', on);
      if (on) t.btn.setAttribute('aria-current', opts.current ?? 'page');
      else t.btn.removeAttribute('aria-current');
    }
    place();
  };
  // laid out later, re-wrapped or resized: the line follows
  if (view?.ResizeObserver) {
    const size = new view.ResizeObserver(place);
    size.observe(el);
    for (const tab of tabs) size.observe(tab.text);
    signal.addEventListener('abort', () => size.disconnect(), { once: true });
  }
  paint();

  return {
    el,
    setValue(value: string): void {
      current = value;
      paint();
    },
    giveWay(steps, parts, taken) {
      fitRow(el, signal, {
        steps, parts: `.pagetab, ${parts}`, settled: () => { place(); taken?.(Number(el.dataset.fit === 'wrap' ? steps : el.dataset.fit)); },
        apply: (step) => {
          el.dataset.fit = step === steps ? 'wrap' : String(step);
          el.style.setProperty('--tab-gap', `${MIN_GAP}px`);
        },
      });
    },
  };
}
