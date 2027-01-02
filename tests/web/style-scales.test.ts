/**
 * The stylesheets take their numbers from the scales in styles.css: spacing, type, corners, stacking, times and page widths.
 * A value off its scale is listed in EXCEPTIONS with its stylesheet.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { hostSheets, list, panelSheets } from './support/stylesheets.ts';

const entry = readFileSync('src/web/public/styles.css', 'utf8');
const scale = (name: string): Set<number> => new Set(new RegExp(`\\b${name} ([\\d ]+)`).exec(entry.replace(/\s*\n\s*/g, ' '))![1]!.trim().split(/\s+/).map(Number));
/** 0 and a hairline of 1 belong to every spacing. */
const spacing = new Set([0, 1, ...scale('spacing')]), type = scale('type');

const pixels = (value: string): number[] => [...value.matchAll(/(-?\d*\.?\d+)px/gi)].map((m) => Math.abs(Number(m[1])));
/** A size that follows the text it stands in, and so is on no scale. */
const relative = (value: string): boolean => /(?<![\w.])-?\d*\.?\d+r?em\b/i.test(value);
const RULES: Array<{ property: RegExp; off(value: string): boolean }> = [
  { property: /^(padding|margin|gap|row-gap|column-gap)(-.+)?$/, off: (v) => relative(v) || pixels(v).some((n) => !spacing.has(n)) },
  { property: /^font(-size)?$/, off: (v) => relative(v) || pixels(v).some((n) => !type.has(n)) },
  { property: /^border(-[a-z]+)*-radius$/, off: (v) => relative(v) || pixels(v).length > 0 },
  { property: /^z-index$/, off: (v) => (v.match(/\d+/g) ?? []).some((n) => Number(n) >= 20) },
  { property: /^(transition(-duration|-delay)?|animation-duration)$/, off: (v) => /(^|[\s,(])(?!0m?s)\d*\.?\d+m?s\b/.test(v) },
  // a loop keeps its own pace, also where the low level starts it again; what plays once takes a --motion-* time
  { property: /^animation$/, off: (v) => v.split(/,(?![^(]*\))/).some((one) => !/\binfinite\b/.test(one) && /(^|[\s,(])(?!0m?s)\d*\.?\d+m?s\b/.test(one)) },
];

/** `property:value` off its scale: bubbles' corners, room left for a fixed control, offsets that centre one, small marks. */
const EXCEPTIONS: Record<string, string[]> = {
  'src/web/client/features/prompts/prompts.css': ['font-size:10px', 'padding-right:74px'],
  'src/web/client/features/usage/usage.css': ['border-radius:min(3px, 25%)'],
  'src/web/public/styles.css': [
    'animation-duration:var(--toast-duration, 2000ms) !important',
    'animation:toast var(--toast-duration, 2000ms) var(--motion-out) forwards',
    'border-radius:14px 4px 14px 14px',
    'border-radius:4px 14px 14px 14px',
    'border-radius:calc(var(--radius-md) - 2px)',
    'column-gap:var(--tab-gap,28px)',
    'gap:.35em',
    'margin-left:max(0px,calc((100cqw - 880px) / 2 - var(--page-sheet-room)))',
    'margin-top:-18px',
    'margin-top:-7px',
    'padding-bottom:154px',
    'padding-right:36px',
    'padding-right:64px',
    'padding:0 var(--page-gutter) 56px',
    'padding:16px 64px 16px 64px',
    'padding:16px 76px',
    'padding:32px var(--page-gutter) 56px',
    'padding:56px 84px 24px',
  ],
};

/** The variables of styles.css. */
const values = new Map([...entry.replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)].reverse().map((m) => [m[1]!, m[2]!.trim()]));

function offScale(file: string): string[] {
  const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const found: string[] = [];
  // a loop keeps its own pace here as well
  const timed = css.replace(/animation-duration:[^;{}]*;(?=[^{}]*animation-iteration-count:\s*infinite)/g, '');
  for (const [, property, value] of timed.matchAll(/(?<=[{;\s])([a-z-]+)\s*:\s*([^;{}]+)/g)) {
    // what a variable comes to is not a literal of this stylesheet; what stands in for one that is not set is, apart from a token's (below)
    const literal = value!.replace(/!important/, '').replace(/var\((--[\w-]+)(?:,((?:[^()]|\([^()]*\))*))?\)/g, (_, name: string, instead = '') => (values.has(name) ? '' : instead)).trim();
    if (/^\.001ms$/.test(literal)) continue;
    if (RULES.some((rule) => rule.property.test(property!) && rule.off(literal))) found.push(`${property}:${value!.trim().replace(/\s+/g, ' ')}`);
  }
  return found;
}

const sheets = [...hostSheets(), ...panelSheets()];

it('every stylesheet keeps to the scales, apart from the listed exceptions', () => {
  const off = Object.fromEntries(sheets.map((file) => [file, [...new Set(offScale(file))].sort()]).filter(([, found]) => found!.length));
  expect(off).toEqual(EXCEPTIONS);
});

it('finds a value off its scale inside calc(), in place of an unset variable and in em', () => {
  const off = (property: string, value: string) => RULES.some((rule) => rule.property.test(property) && rule.off(value));
  expect([['padding', 'calc(100% - 13px)'], ['margin', '1.1em'], ['font-size', 'clamp(9px, 1vw, 15px)'], ['border-radius', '.6em'], ['z-index', 'calc(50)']].filter(([p, v]) => !off(p!, v!))).toEqual([]);
  expect([['padding', 'calc(100% - 12px)'], ['font-size', '13px'], ['z-index', '3']].filter(([p, v]) => off(p!, v!))).toEqual([]);
});

it('calls each colour by one name, not by the older one panels may still use', () => {
  const other = /var\(--(background|surface|surface-hover|foreground|muted-foreground|border|border-strong)[,)]/;
  expect(hostSheets().flatMap((file) => readFileSync(file, 'utf8').split('\n').filter((line) => other.test(line) && !/^\s*--color-/.test(line)))).toEqual([]);
});

it('a page changes its layout only at the shared widths, a dialog and the frame at the window\'s', () => {
  const WIDTHS = { container: ['max 960', 'max 760', 'max 720', 'max 560', 'max 380'], media: ['max 720', 'min 721'] };
  const off = sheets.flatMap((file) => [...readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/@(media|container)([^{]*width[^{]*)\{/g)]
    .filter(([, kind, condition]) => {
      const named = [...condition!.matchAll(/\((max|min)-width:\s*(\d+)px\)/g)].map(([, side, px]) => `${side} ${px}`);
      return !named.length || named.some((width) => !WIDTHS[kind as keyof typeof WIDTHS].includes(width));
    }).map(([, kind, condition]) => `${file}: @${kind}${condition}`));
  expect(off).toEqual([]);
});

/** The variables and classes of `text` that neither `css` defines. */
function unknown(text: string, css: string): string[] {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const classes = new Set([...plain.matchAll(/\.(-?[a-zA-Z][\w-]*)/g)].map((m) => m[1]!)), names = new Set([...plain.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
  return [...new Set([
    ...[...text.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!).filter((name) => !names.has(name)),
    ...[...text.matchAll(/\bh\(\s*'[\w-]+',\s*'([^']+)'/g)].flatMap((m) => m[1]!.split(/\s+/)).filter((name) => name && !classes.has(name)),
  ])];
}
it('the built-in panels use only classes and variables that exist', () => {
  expect(unknown("ui.h('div', 'known nope'); x = 'var(--gone)'", '.known{--here:1}')).toEqual(['--gone', 'nope']);
  const host = hostSheets().map((file) => readFileSync(file, 'utf8')).join('\n');
  const files = list('src/*', 'bots/*').filter((file) => /\/webui\/.*\.(ts|tsx|css)$/.test(file) && !file.startsWith('src/web/'));
  expect(files.length).toBeGreaterThan(5);
  const found = files.flatMap((file) => {
    // the three bots' panels share one sheet, Cormini's
    const own = files.filter((other) => other.endsWith('.css') && other.startsWith(file.startsWith('bots/') ? 'bots/' : file.slice(0, file.indexOf('/webui/') + 7)));
    return unknown(readFileSync(file, 'utf8'), [host, ...own.map((other) => readFileSync(other, 'utf8'))].join('\n')).map((name) => `${file}: ${name}`);
  });
  expect(found).toEqual([]);
});

it('never turns the pointer into a question mark', () => {
  expect(sheets.filter((file) => /cursor:\s*help/.test(readFileSync(file, 'utf8')))).toEqual([]);
});

it('draws every icon in one line weight', () => {
  const heavier = /(?:\.icon|\bsvg)\b[^{}]*\{[^}]*stroke-width/;
  expect(sheets.flatMap((file) => readFileSync(file, 'utf8').split('\n').filter((line) => heavier.test(line) && !line.includes('stroke-width: 1.6px')))).toEqual([]);
});
