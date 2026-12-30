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
  expect(found(new RegExp(`[${han}”）」] ?[,;:!?(]|[,;:(] ?[${han}“「]`)).filter((line) => !line.includes('worldLayoutInvalid'))).toEqual([]);
  // worldLayoutInvalid shows a JSON shape. A full-width mark brings its own space
  expect(found(/[：，；。！？（] (?=\$|[\u3400-\u9fffA-Za-z0-9])/)).toEqual([]);
});

it('ends no title, label, placeholder or single failure with a full stop', () => {
  expect(found(/\b\w*(Title|Label|Placeholder|Failed): [^。]*。['"`],?\s*$/)).toEqual([]);
});

it('draws icons from icons.ts, not with characters', () => {
  expect(lines((file) => /\/strings(\.[\w-]+)?\.ts$/.test(file) && (file.startsWith('src/web/client/') || file.includes('/webui/')), /[\u2600-\u26ff\u2713-\u2718\u23cf-\u23fa\u21bb\u25c9\u25cf\u25d0-\u25d7]/)).toEqual([]);
});
