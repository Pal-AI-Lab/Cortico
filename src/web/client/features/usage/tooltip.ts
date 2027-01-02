/**
 * 随鼠标移动的 tooltip。位于本页 root，使用 fixed 定位并随卸载移除。
 */

import type { Disposable } from '../../../shared/client-panel.ts';
import { hideTip, showTip } from '../../ui/tip.ts';
import { contentEdges, type Edges } from '../../ui/content-edges.ts';

/** 鼠标与浮层之间留的空隙，也是碰到视口边缘时翻转的余量。 */
const TIP_PAD = 14;
/** 贴边时离视口边缘至少留这么多。 */
const TIP_EDGE = 8;

export interface UsageTip extends Disposable {
  /** 浮层节点本身（`.u-tip`）。 */
  readonly el: HTMLElement;
  /**
   * 显示一段正文。`key` 相同就**不重写 innerHTML**——鼠标在同一个段里移动会每帧
   * 触发一次，重写等于每帧重建一棵子树（也会打断文本选取）。
   */
  show(html: string, key: string): void;
  /** 跟着鼠标走，碰到内容或视口的边缘翻到另一侧。 */
  move(ev: { clientX: number; clientY: number }): void;
  /** 收起。 */
  hide(): void;
}

/** host 通常为 feature 的 root。HTML 来自 uTipHtml，所有外部文本必须经过 escaping。 */
export function createUsageTip(doc: Document, host: HTMLElement): UsageTip {
  const el = doc.createElement('div');
  el.className = 'u-tip viewport-overlay hidden';
  host.appendChild(el);
  let curKey: string | undefined;
  /** The tip's size, measured once per body, so a move does not lay out the page. */
  let size: { width: number; height: number } | undefined;
  let edges: Edges | undefined;
  let disposed = false;

  return {
    el,
    show(html, key) {
      if (disposed) return;
      if (curKey !== key) {
        el.innerHTML = html;
        curKey = key;
        size = edges = undefined;
      }
      showTip(el);
    },
    move(ev) {
      if (disposed) return;
      const view = doc.defaultView;
      const r = (size ??= el.getBoundingClientRect());
      let x = ev.clientX + TIP_PAD;
      let y = ev.clientY + TIP_PAD;
      const vw = view?.innerWidth ?? 0;
      edges ??= contentEdges(host);
      const inside = edges && r.width <= edges.right - edges.left ? edges : { left: TIP_EDGE, right: vw - TIP_EDGE };
      const vh = view?.innerHeight ?? 0;
      if (vw && x + r.width > inside.right) x = ev.clientX - r.width - TIP_PAD;
      if (vh && y + r.height > vh - TIP_EDGE) y = ev.clientY - r.height - TIP_PAD;
      el.style.left = Math.max(inside.left, x) + 'px';
      el.style.top = Math.max(TIP_EDGE, y) + 'px';
    },
    hide() {
      hideTip(el);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      el.remove();
    },
  };
}
