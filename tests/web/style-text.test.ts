/** Text on screen has no middle dot, and Simplified Chinese quotes with “”. */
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
