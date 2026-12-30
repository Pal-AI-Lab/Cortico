// @vitest-environment jsdom
/** Hover hints reach the keyboard and a touch as well as the mouse. */
import { afterEach, expect, it, vi } from 'vitest';
import { mountHoverHints } from '../../src/web/client/ui/hover-hint.ts';

const life = new AbortController();
afterEach(() => { document.body.replaceChildren(); });
const box = () => document.querySelector('.hover-hint')!;

it('shows on keyboard focus and on a tap, and stays away from a tapped button', () => {
  mountHoverHints(document, life.signal);
  const hints = box();
  document.body.insertAdjacentHTML('beforeend', '<span id="a" tabindex="0" title="why">Offline</span><button id="b" title="save">S</button>');
  const span = document.getElementById('a')!, button = document.getElementById('b')!;
  vi.spyOn(span, 'matches').mockReturnValue(true);
  span.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  expect(hints.textContent).toBe('why');
  span.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  const tap = (el: Element) => el.dispatchEvent(Object.assign(new MouseEvent('click', { bubbles: true }), { pointerType: 'touch' }));
  hints.textContent = '';
  tap(button);
  expect(hints.textContent).toBe('');
  tap(span);
  expect(hints.textContent).toBe('why');
  expect(hints.classList.contains('hidden')).toBe(false);
  window.dispatchEvent(new Event('hashchange'));
  expect(hints.classList.contains('hidden')).toBe(true);
  life.abort();
});
