/** The one way back a page has at its top left: a chevron without a frame (styles.css `.back-button`), `label` its hint. */
import { icon } from './icons.ts';

export function backButton(doc: Document, signal: AbortSignal, label: string, onBack: () => void): HTMLButtonElement {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'back-button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon(doc, 'chevron-left'));
  button.addEventListener('click', onBack, { signal });
  return button;
}
