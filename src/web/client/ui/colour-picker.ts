/**
 * A picker for any colour: a field of saturation across and brightness up, a strip of hues under it, and the numbers of
 * the colour in one of FORMATS. The colour is kept as hue, saturation and value, so a hue outlives a trip through grey
 * or black.
 */
import { clamp, hexOf, hslToHsv, hsvToHsl, hsvToRgb, parseHex, rgbOf, rgbToHsv, type Triple } from './colour.ts';

const DEGREES_AND_SHARES: Triple = [360, 100, 100];
/** The numbers of a colour: their names, their largest values, and to and from hue, saturation and value. */
const FORMATS: Record<'RGB' | 'HSV' | 'HSL', { max: Triple; of(hsv: Triple): Triple; to(numbers: Triple): Triple }> = {
  RGB: { max: [255, 255, 255], of: hsvToRgb, to: rgbToHsv },
  HSV: { max: DEGREES_AND_SHARES, of: ([h, s, v]) => [h, s * 100, v * 100], to: ([h, s, v]) => [h, s / 100, v / 100] },
  HSL: { max: DEGREES_AND_SHARES, of: (c) => { const [h, s, l] = hsvToHsl(c); return [h, s * 100, l * 100]; }, to: ([h, s, l]) => hslToHsv([h, s / 100, l / 100]) },
};
type Format = 'HEX' | keyof typeof FORMATS;
const IDS: readonly Format[] = ['HEX', 'RGB', 'HSV', 'HSL'];
/** The one picked last, for the next picker too. */
let format: Format = 'HEX';

export function colourPicker(doc: Document, opts: {
  hex: string;
  label: string;
  /** Names of the field and the strip for a screen reader. */
  shadeLabel: string;
  hueLabel: string;
  /** With every change, `#rrggbb`. */
  onInput(hex: string): void;
}): HTMLElement {
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = '') => {
    const node = doc.createElement(tag); node.className = cls; node.textContent = text; return node;
  };
  let hsv = rgbToHsv(rgbOf(opts.hex));
  /** Takes a colour typed in; a grey has no hue and black no saturation of its own, so what was there stays. */
  const take = ([h, s, v]: Triple) => { hsv = [s && v ? h : hsv[0], v ? s : hsv[1], v]; };
  const el = make('div', 'picker');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', opts.label);

  /** A field the pointer and the arrow keys move a knob in; `move(x, y)` takes shares of its box, `step(x, y)` whole steps. */
  function field(cls: string, name: string, move: (x: number, y: number) => void, step: (x: number, y: number) => void) {
    const box = make('div', cls), knob = box.appendChild(make('span', 'picker-knob'));
    box.tabIndex = 0;
    box.setAttribute('role', 'slider');
    box.setAttribute('aria-label', name);
    let held = false;
    const to = (e: PointerEvent) => {
      const r = box.getBoundingClientRect();
      move(clamp((e.clientX - r.left) / r.width, 1), clamp((e.clientY - r.top) / r.height, 1));
      changed();
    };
    const end = () => { held = false; };
    box.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      e.preventDefault();
      box.setPointerCapture?.(e.pointerId);
      box.focus({ preventScroll: true });
      held = true;
      to(e);
    });
    box.addEventListener('pointermove', (e) => { if (!held) return; if (e.buttons) to(e); else end(); });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) box.addEventListener(type, end);
    box.addEventListener('keydown', (e) => {
      const by = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1], Home: [-1000, 0], End: [1000, 0] } as Record<string, [number, number]>)[e.key];
      if (!by) return;
      e.preventDefault();
      const far = e.shiftKey ? 10 : 1;
      step(by[0] * far, by[1] * far);
      changed();
    });
    el.append(box);
    return { box, knob };
  }
  const shade = field('picker-shade', opts.shadeLabel,
    (x, y) => { hsv = [hsv[0], x, 1 - y]; },
    (x, y) => { hsv = [hsv[0], clamp(hsv[1] + x / 100, 1), clamp(hsv[2] + y / 100, 1)]; });
  const hue = field('picker-hue', opts.hueLabel,
    (x) => { hsv = [x * 360, hsv[1], hsv[2]]; },
    (x, y) => { hsv = [clamp(hsv[0] + x + y, 360), hsv[1], hsv[2]]; });
  hue.box.setAttribute('aria-valuemax', '360');

  const row = el.appendChild(make('div', 'picker-row'));
  const chips = row.appendChild(make('div', 'picker-formats')), numbers = row.appendChild(make('div', 'picker-numbers'));
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', opts.label);
  for (const id of IDS) {
    const chip = make('button', 'picker-format', id);
    chip.type = 'button';
    chip.addEventListener('click', () => { format = id; fields(); });
    chips.append(chip);
  }
  const now = () => hexOf(hsvToRgb(hsv));

  let inputs: HTMLInputElement[] = [];
  /** One text field; what is typed counts once `read` can make a colour of it, and leaving the field writes it out. */
  function input(name: string, cls: string, read: () => Triple | null): HTMLInputElement {
    const one = make('input', `picker-input ${cls}`);
    one.type = 'text'; one.spellcheck = false; one.autocomplete = 'off';
    one.setAttribute('aria-label', name);
    one.addEventListener('focus', () => one.select());
    one.addEventListener('input', () => { const next = read(); if (!next) return; take(next); changed(true); });
    one.addEventListener('change', () => show());
    return one;
  }
  const whole = (one: HTMLInputElement) => (/^\d+$/.test(one.value.trim()) ? Number(one.value) : NaN);
  function fields(): void {
    for (const chip of chips.children) chip.setAttribute('aria-pressed', String(chip.textContent === format));
    if (format === 'HEX') {
      inputs = [input('HEX', 'is-hex', () => { const hex = parseHex(inputs[0]!.value); return hex ? rgbToHsv(rgbOf(hex)) : null; })];
      numbers.replaceChildren(...inputs);
    } else {
      const { max, to } = FORMATS[format];
      const read = () => {
        const typed = inputs.map(whole);
        return typed.some(Number.isNaN) ? null : to(typed.map((v, n) => clamp(v, max[n]!)) as Triple);
      };
      inputs = [...format].map((name, n) => {
        const one = input(name, 'is-number', read);
        one.inputMode = 'numeric';
        one.addEventListener('keydown', (e) => {
          const by = ({ ArrowUp: 1, ArrowDown: -1 } as Record<string, number>)[e.key], value = whole(one);
          if (!by || Number.isNaN(value)) return;
          e.preventDefault();
          one.value = String(clamp(value + by * (e.shiftKey ? 10 : 1), max[n]!));
          one.dispatchEvent(new Event('input'));
        });
        return one;
      });
      numbers.replaceChildren(...inputs.map((one) => { const cell = make('label', 'picker-number', one.getAttribute('aria-label')!); cell.append(one); return cell; }));
    }
    show();
  }

  /** Draws the colour; the fields being typed in keep what was typed. */
  function show(typing = false): void {
    const [h, s, v] = hsv, hex = now();
    el.style.setProperty('--hue', `hsl(${h} 100% 50%)`);
    el.style.setProperty('--picked', hex);
    shade.knob.style.left = `${s * 100}%`;
    shade.knob.style.top = `${(1 - v) * 100}%`;
    hue.knob.style.left = `${h / 3.6}%`;
    shade.box.setAttribute('aria-valuenow', String(Math.round(s * 100)));
    shade.box.setAttribute('aria-valuetext', `${Math.round(s * 100)}%, ${Math.round(v * 100)}%`);
    hue.box.setAttribute('aria-valuenow', String(Math.round(h)));
    if (typing) return;
    if (format === 'HEX') inputs[0]!.value = hex.toUpperCase();
    else FORMATS[format].of(hsv).forEach((n, i) => { inputs[i]!.value = String(Math.round(n)); });
  }
  function changed(typing = false): void { show(typing); opts.onInput(now()); }
  fields();
  return el;
}
