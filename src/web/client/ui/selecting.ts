/** Whether the user has text selected in `el`, which a redraw would take away. */
export function selecting(el: HTMLElement): boolean {
  const selection = el.ownerDocument.getSelection();
  return !!selection && !selection.isCollapsed && selection.rangeCount > 0 && selection.getRangeAt(0).intersectsNode(el);
}
