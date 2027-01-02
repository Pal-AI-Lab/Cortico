import type { WebUi } from '../../shared/client-panel.ts';
import { icon } from './icons.ts';
import { S } from './strings.ts';

/** A copy button that shows the copy icon; its hint says what it copies. */
export function copyIcon(ui: WebUi, text: string | (() => string), label: string = S.copy): HTMLButtonElement {
  const button = ui.copyButton(text, { size: 'sm', label });
  button.replaceChildren(icon(button.ownerDocument, 'copy'));
  button.classList.add('extension-icon-button');
  button.setAttribute('aria-label', label);
  button.title = label;
  return button;
}
