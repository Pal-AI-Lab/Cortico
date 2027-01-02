/** Text on screen has no middle dot; Chinese takes full-width marks, and Simplified Chinese quotes with “”. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { list } from './support/stylesheets.ts';

/** What reads the marks in text people write. */
const READS = new Set(['src/web/client/features/extensions/search.ts']);
const files = list('src/web', 'src/worlds').filter((file) => (file.startsWith('src/web/') || /\/webui\/|\/overlay\/web\/|\/strings(\.[\w-]+)?\.ts$/.test(file)) && /\.(ts|tsx|js|css|html)$/.test(file) && !READS.has(file));
const lines = (pick: (file: string) => boolean, mark: RegExp): string[] => files.filter(pick).flatMap((file) => readFileSync(file, 'utf8').split('\n')
  .flatMap((line, i) => (mark.test(line.replace(/(^|\s)\/\/ .*$/, '')) && !/^\s*(\/?\*|<!--)/.test(line) ? [`${file}:${i + 1} ${line.trim().slice(0, 80)}`] : [])));

it('separates nothing with a middle dot', () => {
  expect(files.length).toBeGreaterThan(150);
  expect(lines(() => true, /·|\\u00b7|\\b7\b|&middot;/i)).toEqual([]);
});

it('quotes Simplified Chinese with curly quotes', () => {
  const text = (file: string) => /^src\/web\/client\/.*\/strings\.ts$|^src\/worlds\/\w+\/webui\/strings\.ts$|\.html$/.test(file);
  expect(files.filter(text).length).toBeGreaterThan(10);
  expect(lines(text, /[「」]/)).toEqual([]);
});

/** The texts written in Chinese: each strings.ts, and its Traditional Chinese beside it. */
const chinese = list('src', 'bots').filter((file) => /\/strings(\.zh-Hant)?\.ts$|^bots\/.*\/webui\/\w+\.ts$/.test(file));
const found = (mark: RegExp): string[] => chinese.flatMap((file) => readFileSync(file, 'utf8').split('\n')
  .flatMap((line, i) => (!/^\s*(\/?\*|\/\/)/.test(line) && mark.test(line.replace(/\s\/\/ .*$/, '')) ? [`${file}:${i + 1} ${line.trim().slice(0, 80)}`] : [])));

it('writes Chinese with full-width marks', () => {
  expect(chinese.length).toBeGreaterThan(40);
  const han = '\\u3400-\\u9fff';
  expect(found(new RegExp(`[${han}”）」] ?[,;:!?(]|[,;:(] ?[${han}“「]`)).filter((line) => !line.includes('worldLayoutInvalid') && /[\u3400-\u9fff]/.test(line))).toEqual([]);
  // worldLayoutInvalid shows a JSON shape. A full-width mark brings its own space
  expect(found(/[：，；。！？（] (?=\$|[\u3400-\u9fffA-Za-z0-9])/)).toEqual([]);
});

it('ends no title, label, placeholder or single failure with a full stop', () => {
  expect(found(/\b\w*(Title|Label|Placeholder|Failed): [^。]*。['"`],?\s*$/)).toEqual([]);
});

const code = (file: string): string[] => readFileSync(file, 'utf8').split('\n').map((line) => (/^\s*(\/?\*|\/\/|<!--)/.test(line) ? '' : line.replace(/\s\/\/ .*$|\/\*.*?\*\//g, '')));

it('draws icons from icons.ts, not with characters', () => {
  const drawn = list('src', 'bots').filter((file) => /\.(ts|js|css|html)$/.test(file) && (/^src\/web\/(client|public)\//.test(file) || /\/webui\/|\/overlay\/web\//.test(file)));
  expect(drawn.length).toBeGreaterThan(200);
  // “→” between two versions, the “⌘” key and “×” between two numbers are text
  const glyph = /[\u2190\u2191\u2193-\u21ff\u2300-\u2317\u2319-\u23ff\u25a0-\u27bf\u2039\u203a\u2b00-\u2bff\ufe0f]|(['"`])×\1/;
  expect(drawn.flatMap((file) => code(file).flatMap((line, i) => (glyph.test(line) ? [`${file}:${i + 1} ${line.trim().slice(0, 80)}`] : [])))).toEqual([]);
});

/** Chinese in a built-in bot's panels reaches every language: it belongs in strings.ts. */
it('keeps the built-in bots\' panel text in strings files', () => {
  const panels = list('bots').filter((file) => !/\/strings\.ts$/.test(file) && /\/webui\/[\w-]+\.ts$|\/webUiSurface\.ts$|\/webui-page\.ts$|\/persona\/config\.ts$/.test(file));
  expect(panels.length).toBeGreaterThan(10);
  const left = panels.flatMap((file) => code(file).flatMap((line, i) => (/[\u3400-\u9fff]/.test(line) && !line.includes('commitAll') && !/^\s*`WebUI /.test(line) ? [`${file}:${i + 1} ${line.trim().slice(0, 80)}`] : [])));
  expect(left).toEqual([]);
});

it('leaves no Chinese in the other languages of the built-in bots', () => {
  const other = list('bots').filter((file) => /\/strings\.(ko|fr|de|es-419|pt-BR|it|ru)\.ts$/.test(file));
  expect(other.length).toBe(7 * 6);
  expect(other.flatMap((file) => code(file).filter((line) => /[\u3400-\u9fff]/.test(line)).map((line) => `${file} ${line.trim().slice(0, 80)}`))).toEqual([]);
});
