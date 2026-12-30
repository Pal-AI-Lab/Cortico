/**
 * 盖在页面区上面的整页(扩展详情用它):白底的一层，左上角一个返回按钮，内容在中间一栏。
 * 进场时底色原地渐显、内容从下面升上来；退场时底色淡出、内容往下落。样式在 styles.css 的 `.page-sheet`。
 */
import { cssMs, motionLevel, motionTiming } from '../core/motion.ts';
import { backButton } from './back.ts';
import { S } from './strings.ts';

/**
 * 一块从下面升上来(`from` px)、渐显；动效为「中」时只渐显，「低」时不动。
 * 升起用长一点、收尾很缓的曲线；渐显短一些、匀一些(默认升起时长的七成),升到一半时已经看清。
 */
export function rise(win: Window, el: HTMLElement, from: number, duration: number, delay = 0, fade = Math.round(duration * .7)) {
  const level = motionLevel(win);
  if (level === 'low' || !el.animate) return;
  if (level === 'high') el.animate([{ transform: `translateY(${from}px)` }, { transform: 'none' }], { duration, delay, easing: motionTiming(el).easing, fill: 'backwards' });
  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: fade, delay, easing: motionTiming(el).easing, fill: 'backwards' });
}

/**
 * 底色渐显渐隐的时长和曲线：styles.css 的 `--page-sheet-fade` 和 `--motion-out`,一处定。
 */
function sheetFade(sheet: HTMLElement): KeyframeAnimationOptions {
  return { duration: cssMs(sheet, '--page-sheet-fade', 200), easing: motionTiming(sheet).easing };
}

/**
 * 整层进场：底色原地渐显(底色要是跟着升，顶上那一条会最后才被盖住，底下紧贴页签栏的标题看着像压在这一页上面),
 * 起步快，很快把底下的页面盖住；上面的东西(返回按钮、内容)从下面升上来、渐显，`parts` 是比它们再晚一点到的内容。
 */
function sheetIn(win: Window, sheet: HTMLElement, parts: Iterable<HTMLElement>) {
  if (motionLevel(win) === 'low' || !sheet.animate) return;
  const layers = [...sheet.children] as HTMLElement[];
  // 退场到一半又打开：先停掉还在往下落的
  for (const layer of layers) for (const running of layer.getAnimations()) running.cancel();
  sheet.animate([{ opacity: 0 }, { opacity: 1 }], sheetFade(sheet));
  for (const layer of layers) rise(win, layer, 40, 300);
  for (const part of parts) rise(win, part, 16, 280, 40);
}

/** 整层退场：底色原地淡出,上面的东西往下落一点。动效为「低」时返回 `undefined`,调用方直接收起。 */
function sheetOut(win: Window, sheet: HTMLElement): Animation | undefined {
  if (motionLevel(win) === 'low' || !sheet.animate) return undefined;
  const timing = sheetFade(sheet);
  if (motionLevel(win) === 'high') for (const layer of sheet.children) (layer as HTMLElement).animate([{ transform: 'none' }, { transform: 'translateY(24px)' }], timing);
  return sheet.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: 'forwards' });
}

/** 停在左上角的返回按钮那一行(`.page-sheet-bar`)。 */
function backBar(doc: Document, signal: AbortSignal, onBack: () => void) {
  const bar = doc.createElement('div'); bar.className = 'page-sheet-bar';
  const back = backButton(doc, signal, S.back, onBack); back.classList.add('page-sheet-back');
  const label = doc.createElement('span'); label.className = 'page-sheet-back-label'; label.textContent = S.back;
  back.append(label);
  bar.append(back);
  return bar;
}

/**
 * 返回按钮放不放得下字：内容左边的留白(从整层内容左边到中间那一栏左边)装不下整个 pill 时收成圆形(styles.css 的 is-compact)。
 * 字宽按当前语言量，所以各语言在各自该收的时候收。刚打开(`initial`)时直接是该有的样子，窗口变宽变窄时才有过渡。
 */
function fitBack(sheet: HTMLElement, column: Element | null, initial = false) {
  const back = sheet.querySelector<HTMLElement>('.page-sheet-back'), label = back?.querySelector<HTMLElement>('.page-sheet-back-label');
  if (!back || !label || !column || sheet.hidden) return;
  const room = column.getBoundingClientRect().left - back.parentElement!.getBoundingClientRect().left;
  // pill 的宽：左右内边距、箭头、字和字前的间距
  const compact = label.scrollWidth + 40 + 12 > room;
  if (compact === back.classList.contains('is-compact')) return;
  const parts = [back, label];
  if (initial) for (const part of parts) part.style.transition = 'none';
  back.classList.toggle('is-compact', compact);
  if (initial) { void back.offsetWidth; for (const part of parts) part.style.transition = ''; }
}

/** How `PageSheet.open` shows a page. */
export interface SheetOpen {
  /** The control that gets focus back once the page closes; a function finds it then (it may have been redrawn). */
  opener?: HTMLElement | null | (() => HTMLElement | null | undefined);
  /** When it replaces an open page, how far the new one rises (px); negative comes down from above. */
  from?: number;
  /** When it opens, parts that arrive a little after the rest. */
  parts?: Iterable<HTMLElement>;
}

export interface PageSheet {
  el: HTMLElement;
  /** Opens a page holding `content` (the middle column). Already open, it swaps the content, which rises into place. */
  open(content: HTMLElement, opts?: SheetOpen): void;
  /** Closes it; given `content`, only while that is still the page shown. */
  close(content?: HTMLElement): void;
  /** A package's information on this sheet (extensions/index.ts's `DetailPage`): the handle closes it while still shown. */
  page(box: HTMLElement, opener?: HTMLElement): { dispose(): void };
  readonly isOpen: boolean;
}

/**
 * 一层可开可关的整页，放进 `host`(它要是定位容器)。返回按钮和 Esc 做 `onBack`(默认关上它);`onToggle` 在开、关时
 * 通知调用方。
 */
export function pageSheet(doc: Document, signal: AbortSignal, host: HTMLElement, cls: string, hooks: { onToggle?: (open: boolean) => void; onBack?: () => void } = {}): PageSheet {
  const win = doc.defaultView!;
  const back = () => (hooks.onBack ?? close)();
  const el = doc.createElement('section'); el.className = `page-sheet ${cls}`; el.hidden = true;
  const column = doc.createElement('div'); column.className = 'page-sheet-column';
  el.append(backBar(doc, signal, back), column);
  host.append(el); host.classList.add('page-sheet-host');
  let current: HTMLElement | undefined, opener: SheetOpen['opener'], leaving: Animation | undefined;
  function open(content: HTMLElement, opts: SheetOpen = {}) {
    const opening = el.hidden || !!leaving;
    if (leaving) { leaving.cancel(); leaving = undefined; el.classList.remove('is-leaving'); }
    if (opening) opener = opts.opener ?? (doc.activeElement instanceof HTMLElement ? doc.activeElement : null);
    current = content;
    column.replaceChildren(content);
    el.hidden = false; el.scrollTop = 0;
    fitBack(el, column, true);
    if (opening) { hooks.onToggle?.(true); sheetIn(win, el, opts.parts ?? [column]); }
    else rise(win, column, opts.from ?? 24, 300);
    el.querySelector<HTMLElement>('.page-sheet-back')?.focus({ preventScroll: true });
  }
  function close(content?: HTMLElement) {
    if (el.hidden || leaving || (content && content !== current)) return;
    const focused = el.contains(doc.activeElement) || doc.activeElement === doc.body;
    const done = () => {
      leaving = undefined; current = undefined;
      el.hidden = true; el.classList.remove('is-leaving'); column.replaceChildren();
      hooks.onToggle?.(false);
      const target = typeof opener === 'function' ? opener() : opener;
      if (focused && target?.isConnected) target.focus({ preventScroll: true });
      opener = undefined;
    };
    leaving = sheetOut(win, el);
    // What it covered shows again from the start of the fade (styles.css)
    el.classList.add('is-leaving');
    if (!leaving) done();
    else void leaving.finished.then(() => { leaving?.cancel(); done(); }, () => undefined);
  }
  if (win.ResizeObserver) { const size = new win.ResizeObserver(() => fitBack(el, column)); size.observe(el); signal.addEventListener('abort', () => size.disconnect(), { once: true }); }
  el.addEventListener('keydown', event => {
    // 页上开着弹窗(详情、确认框)时 Esc 归弹窗关
    if (event.key === 'Escape' && !event.defaultPrevented && !doc.querySelector('.modal[aria-modal="true"]')) { event.preventDefault(); back(); }
  }, { signal });
  signal.addEventListener('abort', () => { el.remove(); if (!host.querySelector(':scope>.page-sheet')) host.classList.remove('page-sheet-host'); }, { once: true });
  return {
    el, open, close,
    page: (box, from) => { open(box, { opener: from }); return { dispose: () => close(box) }; },
    get isOpen() { return !el.hidden && !leaving; },
  };
}
