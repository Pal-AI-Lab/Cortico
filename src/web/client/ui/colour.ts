/** Reading, writing and converting colours. Hues are 0–360, red, green and blue 0–255, the rest shares of 1. */
export type Triple = [number, number, number];
export const clamp = (v: number, max: number): number => Math.min(max, Math.max(0, v));

/** `#rgb` or `#rrggbb`, the `#` left out or not, as `#rrggbb`; null for anything else. */
export function parseHex(text: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim())?.[1]!.toLowerCase();
  return m ? `#${m.length === 3 ? [...m].map((c) => c + c).join('') : m}` : null;
}

/** `#rrggbb` as [r, g, b]. */
export function rgbOf(hex: string): Triple {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

/** [r, g, b] as `#rrggbb`. */
export const hexOf = (rgb: Triple): string => `#${rgb.map((v) => Math.round(clamp(v, 255)).toString(16).padStart(2, '0')).join('')}`;

export function rgbToHsv([r, g, b]: Triple): Triple {
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, max ? d / max : 0, max / 255];
}
export function hsvToRgb([h, s, v]: Triple): Triple {
  const at = (n: number) => { const k = (n + h / 60) % 6; return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))); };
  return [at(5), at(3), at(1)];
}
/** Between HSV and HSL, whose hue is the same. */
export function hsvToHsl([h, s, v]: Triple): Triple {
  const l = v * (1 - s / 2);
  return [h, l > 0 && l < 1 ? (v - l) / Math.min(l, 1 - l) : 0, l];
}
export function hslToHsv([h, s, l]: Triple): Triple {
  const v = l + s * Math.min(l, 1 - l);
  return [h, v ? 2 * (1 - l / v) : 0, v];
}
