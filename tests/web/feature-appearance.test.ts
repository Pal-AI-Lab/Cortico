// @vitest-environment jsdom
/** The appearance page keeps colours that are not saved yet (`features/appearance/index.ts`). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mountAppearance } from '../../src/web/client/features/appearance/index.ts';
import { S } from '../../src/web/client/features/appearance/strings.ts';
import { BUILTIN_SCHEMES, THEME_MODE_LABELS } from '../../src/web/client/theme/registry.ts';
import { applyStoredTheme, disposeThemeStudio } from '../../src/web/client/theme/studio.ts';
import { createWebUi } from '../../src/web/client/ui/index.ts';
import { Lifecycle } from '../../src/web/client/core/lifecycle.ts';

type Any = any;
let life: Lifecycle, root: HTMLElement, saved: Any[], fails: string | null;
beforeEach(() => {
  saved = []; fails = null;
  applyStoredTheme(document, {
    media: { matches: false, addEventListener() {}, removeEventListener() {} } as Any, legacy: null,
    injected: { defaultScheme: BUILTIN_SCHEMES[0].id, theme: { selectedId: BUILTIN_SCHEMES[0].id, mode: 'light', custom: [] } },
    save: async (state) => { if (fails) throw new Error(fails); saved.push(JSON.parse(JSON.stringify(state))); },
  });
  life = new Lifecycle((error: Any) => { throw error; });
  root = document.createElement('div'); document.body.append(root);
  const ui = createWebUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_: Any, fallback: Any) => fallback, set() {} } });
  mountAppearance({ root, ui, signal: life.signal, lifecycle: life } as Any);
});
afterEach(() => { life.dispose(); disposeThemeStudio(); document.body.replaceChildren(); vi.unstubAllGlobals(); });

const press = (label: string) => [...root.querySelectorAll('button')].find((el) => el.textContent!.includes(label))!.click();
const paper = () => document.documentElement.style.getPropertyValue('--paper');
const cell = () => root.querySelector<HTMLButtonElement>('.theme-color')!;
const picker = () => document.querySelector<HTMLElement>('.theme-picker');
const type = (field: HTMLInputElement, value: string) => { field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); };
const setPaper = (value: string) => { cell().click(); type(picker()!.querySelector('.picker-input')!, value); cell().click(); };

it('brings unsaved colours back after looking at the dark half, and saves both halves together', async () => {
  const light = paper();
  setPaper('#123456');
  expect(paper()).toBe('#123456');
  press(THEME_MODE_LABELS.dark);
  setPaper('#654321');
  press(THEME_MODE_LABELS.light);
  expect(paper()).toBe('#123456');
  press(S.saveAsCustom);
  await vi.waitFor(() => expect(saved.at(-1).custom).toHaveLength(1));
  expect(saved.at(-1).custom[0].palettes.light.paper).toBe('#123456');
  expect(saved.at(-1).custom[0].palettes.dark.paper).toBe('#654321');
  expect(light).not.toBe('#123456');
});

it('puts the colours back on the page when they could not be saved', async () => {
  setPaper('#123456');
  fails = 'disk full';
  press(S.saveAsCustom);
  await vi.waitFor(() => expect(document.querySelector('.extension-problem, .toast')?.textContent).toContain('disk full'));
  expect(paper()).toBe('#123456');
  fails = null;
  press(S.saveAsCustom);
  await vi.waitFor(() => expect(saved.at(-1).custom[0].palettes.light.paper).toBe('#123456'));
});

it('asks before deleting a scheme, and keeps it when the answer is no', async () => {
  press(S.saveAsCustom);
  await vi.waitFor(() => expect(saved.at(-1)?.custom).toHaveLength(1));
  const { name } = saved.at(-1).custom[0], writes = saved.length;
  const answer = async (which: string) => {
    press(S.deleteScheme);
    await vi.waitFor(() => expect(document.querySelector('.modal')?.textContent).toContain(S.deleteTitle(name)));
    document.querySelector<HTMLButtonElement>(`.modal ${which}`)!.click();
    await vi.waitFor(() => expect(document.querySelector('.modal')).toBeNull());
  };
  await answer('.btn:not(.danger)');
  expect(saved).toHaveLength(writes);
  await answer('.btn.danger');
  await vi.waitFor(() => expect(saved.at(-1).custom).toHaveLength(0));
});

it('opens a picker beside a colour, which goes with Escape, a press outside or another scheme', () => {
  const open = () => { cell().click(); expect(picker()).not.toBeNull(); expect(cell().getAttribute('aria-expanded')).toBe('true'); };
  open();
  expect(document.activeElement!.getAttribute('role')).toBe('slider');
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  expect(picker()).toBeNull();
  expect(document.activeElement).toBe(cell());
  open();
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(picker()).toBeNull();
  open();
  press(THEME_MODE_LABELS.dark);
  expect(picker()).toBeNull();
  expect(cell().getAttribute('aria-expanded')).toBe('false');
});

it('stands along the bottom of a phone over a shade that closes it', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  cell().click();
  expect(picker()!.classList.contains('is-sheet')).toBe(true);
  document.querySelector<HTMLElement>('.sheet-shade')!.click();
  expect([picker(), document.querySelector('.sheet-shade')]).toEqual([null, null]);
});
