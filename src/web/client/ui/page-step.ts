import { icon } from './icons.ts';

/** Makes `button` a page-turning button: its words with a chevron on the side it turns to. The page number between the two takes the class `page-of`. */
export function pageStep(button: HTMLButtonElement, side: 'prev' | 'next'): HTMLButtonElement {
  const arrow = icon(button.ownerDocument, side === 'prev' ? 'chevron-left' : 'chevron-right');
  button.classList.add('page-step');
  if (side === 'prev') button.insertBefore(arrow, button.firstChild); else button.append(arrow);
  return button;
}
