// @vitest-environment jsdom
/** The colour picker (`ui/colour-picker.ts`) and the conversions under it. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { hexOf, hslToHsv, hsvToHsl, hsvToRgb, parseHex, rgbOf, rgbToHsv, type Triple } from '../../src/web/client/ui/colour.ts';
import { colourPicker } from '../../src/web/client/ui/colour-picker.ts';

let el: HTMLElement, seen: string[];
const open = (hex: string) => { seen = []; el = colourPicker(document, { hex, label: 'c', shadeLabel: 's', hueLabel: 'h', onInput: (value) => seen.push(value) }); document.body.append(el); };
const chip = (id: string) => [...el.querySelectorAll<HTMLButtonElement>('.picker-format')].find((one) => one.textContent === id)!.click();
const fields = () => [...el.querySelectorAll<HTMLInputElement>('.picker-input')];
const type = (field: HTMLInputElement, value: string) => { field.value = value; field.dispatchEvent(new Event('input')); };
const key = (cls: string, name: string, shiftKey = false) => el.querySelector(cls)!.dispatchEvent(new KeyboardEvent('keydown', { key: name, shiftKey, cancelable: true }));
beforeEach(() => open('#ff0000'));
afterEach(() => { chip('HEX'); document.body.replaceChildren(); });

it('every way of writing a colour comes back to the same one', () => {
  for (const hex of ['#000000', '#ffffff', '#808080', '#123456', '#c0ffee', '#ff00aa', '#00ff01', '#fefefe']) {
    const hsv = rgbToHsv(rgbOf(hex));
    expect(hexOf(hsvToRgb(hsv))).toBe(hex);
    expect(hexOf(hsvToRgb(hslToHsv(hsvToHsl(hsv))))).toBe(hex);
  }
  expect((['f80', '#F80', ' #ff8800 ', '#ff88', 'red', ''] as const).map(parseHex)).toEqual(['#ff8800', '#ff8800', '#ff8800', null, null, null]);
  expect(hexOf([300, -5, 127.6] as Triple)).toBe('#ff0080');
});

it('keeps the hue through grey and black', () => {
  open('#3366cc');
  key('.picker-shade', 'Home');
  expect(seen.at(-1)).toBe('#cccccc');
  key('.picker-shade', 'End');
  expect(Math.round(rgbToHsv(rgbOf(seen.at(-1)!))[0])).toBe(220);
});

it('takes a typed colour once it is whole, and writes it out on leaving the field', () => {
  const [hex] = fields();
  type(hex!, '#12');
  expect(seen).toEqual([]);
  type(hex!, '123456');
  expect(seen).toEqual(['#123456']);
  expect(hex!.value).toBe('123456');
  hex!.dispatchEvent(new Event('change'));
  expect(hex!.value).toBe('#123456');
});

it('shows and reads the numbers of the format picked, holding them in range', () => {
  chip('RGB');
  expect(fields().map((one) => one.value)).toEqual(['255', '0', '0']);
  type(fields()[1]!, '999');
  expect(seen.at(-1)).toBe('#ffff00');
  chip('HSL');
  expect(fields().map((one) => one.value)).toEqual(['60', '100', '50']);
  type(fields()[2]!, 'x');
  expect(seen).toHaveLength(1);
});

it('follows the pointer while it is pressed only', () => {
  const hue = el.querySelector<HTMLElement>('.picker-hue')!;
  hue.getBoundingClientRect = () => ({ left: 0, top: 0, width: 360, height: 12 }) as DOMRect;
  const at = (kind: string, clientX: number, buttons: number) => hue.dispatchEvent(new MouseEvent(kind, { clientX, buttons, cancelable: true }));
  at('pointermove', 100, 0);
  expect(seen).toEqual([]);
  at('pointerdown', 120, 1); at('pointermove', 240, 1); at('pointerup', 240, 0); at('pointermove', 0, 0);
  expect(seen).toEqual(['#00ff00', '#0000ff']);
});
