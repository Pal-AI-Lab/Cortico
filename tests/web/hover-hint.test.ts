// @vitest-environment jsdom
/** Hover hints reach the keyboard and a touch as well as the mouse. */
import { afterEach, expect, it, vi } from 'vitest';
import { explain, mountHoverHints } from '../../src/web/client/ui/hover-hint.ts';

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

it('a title set again under the pointer changes the hint at once and never brings the system tooltip back', async () => {
  const own = new AbortController();
  mountHoverHints(document, own.signal);
  vi.useFakeTimers();
  document.body.insertAdjacentHTML('beforeend', '<button id="c" title="one">Start</button>');
  const el = document.getElementById('c')!;
  el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  vi.advanceTimersByTime(500);
  vi.useRealTimers();
  expect(box().textContent).toBe('one');
  expect(el.getAttribute('aria-description')).toBe('one');
  el.title = 'two';
  await Promise.resolve();
  expect(el.hasAttribute('title')).toBe(false);
  expect(box().textContent).toBe('two');
  expect(el.getAttribute('aria-description')).toBe('two');
  el.title = '';
  await Promise.resolve();
  expect(el.hasAttribute('aria-description')).toBe(false);
  own.abort();
});

it('shows a heading over an explanation in the same box, which the pointer can enter for its links', () => {
  const own = new AbortController();
  mountHoverHints(document, own.signal);
  vi.useFakeTimers();
  document.body.insertAdjacentHTML('beforeend', '<button id="d">D</button><button id="e">E</button><p id="f"></p>');
  const [linked, plain, page] = ['d', 'e', 'f'].map((id) => document.getElementById(id)!);
  explain(linked, 'Official', 'See [the list](https://example.com/list) first');
  explain(plain, '', 'Text alone');
  const over = (el: Element) => { el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })); };
  const shown = () => !box().matches('.hidden, .leaving');
  expect(linked.getAttribute('aria-description')).toBe('See the list first');
  over(linked);
  vi.advanceTimersByTime(500);
  expect([...box().children].map((part) => [part.localName, part.textContent])).toEqual([['b', 'Official'], ['span', 'See the list first']]);
  expect(box().querySelector('a')!.href).toBe('https://example.com/list');
  over(page); vi.advanceTimersByTime(100);
  over(box().querySelector('a')!); vi.advanceTimersByTime(1000);
  expect(shown()).toBe(true);
  over(page); vi.advanceTimersByTime(1000);
  expect(shown()).toBe(false);
  over(plain); vi.advanceTimersByTime(500);
  expect(box().textContent).toBe('Text alone');
  expect(box().querySelector('b')).toBeNull();
  over(page);
  expect(shown()).toBe(false);
  vi.useRealTimers();
  own.abort();
});
