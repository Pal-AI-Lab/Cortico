/** 浮层挂载到调用方提供的 host，并随面板 signal 关闭。confirm 取消或 abort 时返回 false；abort 后不显示新浮层。 */

import type { Disposable, WebUiDialog, WebUiDialogOptions } from '../../shared/client-panel.ts';
import { EXTENSION_PAGE_ATTR } from '../core/scope-css.ts';
import { h } from './dom.ts';
import { icon } from './icons.ts';
import { button, rowbar } from './sheet.ts';
import { S } from './strings.ts';

/** 浮层的生存环境：文档、挂载点、面板生命周期。 */
export interface OverlayEnv {
  doc: Document;
  /** 浮层挂在这里。**不能是面板的 `root`**——那个在 unmount 时会被清空。 */
  host: HTMLElement;
  /** 面板的 `ctx.signal`。abort = 面板没了，浮层必须跟着消失。 */
  signal: AbortSignal;
  /** 扩展面板打开的浮层属于哪一页；那一页的样式表对它生效。宿主自己的浮层不给。 */
  page?: string;
}

/**
 * 一层浮层。`close()` 幂等。
 * `dispose` 与 `close` 是同一个函数：对外（扩展手里的 `Disposable`）叫 dispose，
 * 对内叫 close——不为了统一名字去改契约里那个通用的资源名。
 */
export interface Overlay extends Disposable {
  el: HTMLElement;
  close(): void;
  /** 本层的生命周期：`close()` 即 abort。层内的监听全挂它。 */
  signal: AbortSignal;
}

/** 面板已经 abort 之后的调用返回它：拿到的是个不会爆的空句柄。 */
export const noopDisposable: Disposable = { dispose() {} };

/**
 * 铺一层浮层：进 DOM，接上"面板 abort 就关"。
 *
 * 面板那条 abort 监听自己也挂着本层的 signal（`once` + `signal`），所以浮层先被关掉时
 * 它当场摘掉——不会在面板的 signal 上攒一串已经没用的闭包（那是个真泄漏：一个面板
 * 弹一百次 toast 就攒一百条）。
 */
function openLayer(env: OverlayEnv, el: HTMLElement, onClose?: () => void): Overlay {
  const ac = new AbortController();
  const close = (): void => {
    if (ac.signal.aborted) return;
    ac.abort();
    el.remove();
    onClose?.();
  };
  env.signal.addEventListener('abort', close, { once: true, signal: ac.signal });
  if (env.page) el.setAttribute(EXTENSION_PAGE_ATTR, env.page);
  env.host.appendChild(el);
  return { el, close, signal: ac.signal, dispose: close };
}

/** 每个文档开着的 `.modal`,后开的在后。 */
const openModals = new WeakMap<Document, HTMLElement[]>();

/**
 * 铺一层 `.modal` 遮罩，接好"点遮罩 / 按 Esc 关闭"。叠着几层时 Esc 只关最上面那层；里面的控件自己用掉的 Esc
 * (`preventDefault`)不算。`locked` 返回 true 时两种都不关。
 * `onClose` 只会被调一次；重复调用 `close()` 是安全的。
 */
function openModal(env: OverlayEnv, onClose: () => void, locked: () => boolean = () => false): Overlay {
  const el = h(env.doc, 'div', 'modal');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  const stack = openModals.get(env.doc) ?? [];
  openModals.set(env.doc, stack);
  const layer = openLayer(env, el, () => {
    stack.splice(stack.indexOf(el), 1);
    onClose();
  });
  stack.push(el);

  env.doc.addEventListener(
    'keydown',
    (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !ev.defaultPrevented && stack.at(-1) === el && !locked()) layer.close();
    },
    { signal: layer.signal },
  );
  // 按下位置决定是否关闭，卡片内开始的拖选不关闭弹窗。
  el.addEventListener(
    'mousedown',
    (ev: MouseEvent) => {
      if (ev.target === el && !locked()) layer.close();
    },
    { signal: layer.signal },
  );
  return layer;
}

/** toast 停留多久。 */
const TOAST_MS = 2000;
/** How long an error toast stays; hovering or focusing it pauses the countdown. */
export const ERROR_TOAST_MS = 6000;

/**
 * 底部通知自动消失。每个 ui 实例只保留最新一条；面板 abort 后不显示。
 * 焦点在错误通知里时，Esc 只关闭这条通知，不传给下面的弹窗。
 */
export function toast(
  env: OverlayEnv,
  text: string,
  tone: 'ok' | 'bad' | undefined,
  prev: Overlay | null,
): Overlay | null {
  prev?.close();
  if (env.signal.aborted) return null;
  const el = h(env.doc, 'div', tone === 'bad' ? 'toast bad' : 'toast');
  el.setAttribute('role', tone === 'bad' ? 'alert' : 'status');
  el.append(h(env.doc, 'span', 'toast-text', text));
  const layer = openLayer(env, el);
  const duration = tone === 'bad' ? ERROR_TOAST_MS : TOAST_MS;
  el.style.setProperty('--toast-duration', `${duration}ms`);
  if (tone === 'bad') {
    const close = button(env.doc, layer.signal, '', { size: 'sm', onClick: () => layer.close() });
    close.className = 'extension-problem-close';
    close.setAttribute('aria-label', S.close);
    close.append(icon(env.doc, 'close'));
    el.append(close);
    el.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      layer.close();
    }, { signal: layer.signal });
  }
  let timer = setTimeout(() => layer.close(), duration);
  let remaining = duration, started = Date.now(), paused = false;
  const pause = () => {
    if (paused) return;
    paused = true; remaining -= Date.now() - started;
    clearTimeout(timer); el.style.animationPlayState = 'paused';
  };
  const resume = () => {
    if (!paused || el.matches(':hover') || el.contains(env.doc.activeElement)) return;
    paused = false; started = Date.now();
    el.style.animationPlayState = 'running';
    clearTimeout(timer); timer = setTimeout(() => layer.close(), remaining);
  };
  el.addEventListener('pointerenter', pause, { signal: layer.signal });
  el.addEventListener('pointerleave', resume, { signal: layer.signal });
  el.addEventListener('focusin', pause, { signal: layer.signal });
  el.addEventListener('focusout', resume, { signal: layer.signal });
  // 提前关掉(被下一条顶掉、或面板卸载)时把定时器也撤了,免得留一个空转的回调
  layer.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return layer;
}

/** The × in a dialog's head. */
function closeButton(doc: Document, modal: Overlay): HTMLButtonElement {
  const close = button(doc, modal.signal, '', { size: 'sm', onClick: () => modal.close() });
  close.className += ' extension-icon-button';
  close.title = S.close;
  close.setAttribute('aria-label', S.close);
  close.append(icon(doc, 'close'));
  return close;
}

/**
 * 模态确认。resolve 之后 DOM 与监听都已清干净。`body` 是节点时原样挂入;`ok` 换掉确认键的字。
 * `notice`:只是告知,只有一个「知道了」(见 notice)。
 */
export function confirm(
  env: OverlayEnv,
  opts: { title: string; body?: string | HTMLElement; danger?: boolean; ok?: string; notice?: boolean },
): Promise<boolean> {
  // 面板已经卸了:不弹窗,直接按"没答应"收场
  if (env.signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    // 默认答案就是 false,所以**任何**关闭路径(取消键 / Esc / 点遮罩 / 面板 abort)
    // 都会 resolve false,不必各自记得去 settle。
    let answer = false;
    const giveBack = heldFocus(env.doc);
    const modal = openModal(env, () => { giveBack(); resolve(answer); });
    modal.el.setAttribute('aria-label', opts.title);
    const settle = (v: boolean): void => {
      answer = v;
      modal.close();
    };

    const doc = env.doc;
    const card = h(doc, 'div', 'modalcard is-narrow confirm-card');
    const head = h(doc, 'div', 'modalhead');
    if (opts.danger) head.appendChild(icon(doc, 'warning', 'icon modal-warning'));
    head.appendChild(h(doc, 'span', 'modaltitle', opts.title));
    const body = h(doc, 'div', 'modalbody');
    if (typeof opts.body === 'string') body.appendChild(h(doc, 'div', null, opts.body));
    else if (opts.body) body.appendChild(opts.body);

    const bar = rowbar(doc);
    bar.appendChild(h(doc, 'span', 'grow'));
    if (!opts.notice) bar.appendChild(
      button(doc, modal.signal, S.cancel, { size: 'sm', onClick: () => settle(false) }),
    );
    const ok = button(doc, modal.signal, opts.ok ?? (opts.notice ? S.gotIt : opts.danger ? S.proceedAnyway : S.confirm), {
      size: 'sm',
      variant: opts.danger ? 'danger' : 'primary',
      onClick: () => settle(true),
    });
    bar.appendChild(ok);
    body.appendChild(bar);

    card.append(head, body);
    modal.el.appendChild(card);
    keepTab(modal, card);
    ok.focus?.();
  });
}

/** 告知:与 confirm 同一张卡,只有一个「知道了」,没有要选的。 */
export function notice(env: OverlayEnv, opts: { title: string; body?: string | HTMLElement }): Promise<void> {
  return confirm(env, { ...opts, notice: true }).then(() => undefined);
}

/** busy 不响应 Esc、遮罩或关闭按钮；由返回的 Disposable 或面板 abort 关闭。 */
export function busy(env: OverlayEnv, title: string, text?: string): Disposable {
  if (env.signal.aborted) return noopDisposable;
  const doc = env.doc;
  const el = h(doc, 'div', 'modal busy');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-busy', 'true');
  el.setAttribute('aria-label', title);
  const layer = openLayer(env, el);
  const card = h(doc, 'div', 'modalcard is-narrow');
  const head = h(doc, 'div', 'modalhead');
  head.appendChild(h(doc, 'span', 'modaltitle', title));
  const body = h(doc, 'div', 'modalbody');
  if (text) body.appendChild(h(doc, 'div', 'busytext', text));
  card.append(head, body);
  el.appendChild(card);
  return layer;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/** `from` 里 Tab 停得到的元素。 */
const stops = (from: HTMLElement): HTMLElement[] =>
  [...from.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.checkVisibility?.() ?? true);

/** Tab 只在 `card` 里转。 */
function keepTab(modal: Overlay, card: HTMLElement): void {
  modal.el.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key !== 'Tab') return;
    const all = stops(card), active = card.ownerDocument.activeElement;
    const edge = ev.shiftKey ? all[0] : all.at(-1);
    if (all.length && active !== edge && active !== card) return;
    ev.preventDefault();
    ((ev.shiftKey ? all.at(-1) : all[0]) ?? card).focus();
  }, { signal: modal.signal });
}

/** 记下现在的焦点，返回的函数把它还回去；焦点已经在别处(上面又开了一层)时不抢。 */
function heldFocus(doc: Document): () => void {
  const opener = doc.activeElement as HTMLElement | null;
  return () => {
    if (opener?.isConnected && (!doc.activeElement || doc.activeElement === doc.body)) opener.focus({ preventScroll: true });
  };
}

/** 居中弹窗，见 `WebUi.dialog`。 */
export function dialog(env: OverlayEnv, opts: WebUiDialogOptions): WebUiDialog {
  if (env.signal.aborted) return { ...noopDisposable, setLocked() {} };
  const doc = env.doc;
  const giveBack = heldFocus(doc);
  let locked = false;
  const modal = openModal(env, () => {
    giveBack();
    opts.onClose?.();
  }, () => locked);
  modal.el.setAttribute('aria-label', opts.title);

  const card = h(doc, 'div', 'modalcard dialog-card');
  card.tabIndex = -1;
  const head = h(doc, 'div', 'modalhead');
  const close = closeButton(doc, modal);
  head.append(h(doc, 'span', 'modaltitle', opts.title), close);
  const body = h(doc, 'div', 'modalbody');
  body.appendChild(opts.body);
  card.append(head, body);
  if (opts.actions?.length) {
    const bar = rowbar(doc);
    bar.classList.add('dialog-actions');
    bar.append(...opts.actions);
    card.appendChild(bar);
  }
  modal.el.appendChild(card);

  (stops(body)[0] ?? card).focus({ preventScroll: true });
  keepTab(modal, card);

  return {
    dispose: () => modal.close(),
    setLocked(value) {
      locked = value;
      close.disabled = value;
    },
  };
}

/** 遮罩上居中一张图；点图或遮罩、按 Esc 都关闭。 */
export function lightbox(env: OverlayEnv, src: string, alt = ''): Disposable {
  if (env.signal.aborted) return noopDisposable;
  const modal = openModal(env, () => {});
  modal.el.className = 'modal lightbox';
  const image = h(env.doc, 'img', 'lightbox-image');
  image.alt = alt;
  image.src = src;
  modal.el.appendChild(image);
  modal.el.addEventListener('click', () => modal.close(), { signal: modal.signal });
  return modal;
}

/** 可关闭的抽屉；字符串正文显示为 pre.mono，节点正文直接挂入 modalbody。 */
export function drawer(env: OverlayEnv, title: string, body: string | HTMLElement): Disposable {
  if (env.signal.aborted) return noopDisposable;
  const doc = env.doc;
  const modal = openModal(env, () => {});
  modal.el.setAttribute('aria-label', title);
  const card = h(doc, 'div', 'modalcard');
  const head = h(doc, 'div', 'modalhead');
  head.append(
    h(doc, 'span', 'modaltitle', title),
    closeButton(doc, modal),
  );
  const bodyEl = h(doc, 'div', 'modalbody');
  // 字符串走 pre.mono 保持现状观感;节点直接进,抽屉不必知道里面是什么
  bodyEl.appendChild(typeof body === 'string' ? h(doc, 'pre', 'mono', body) : body);
  card.append(head, bodyEl);
  modal.el.appendChild(card);
  return modal;
}
