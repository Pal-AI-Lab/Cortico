/** The stylesheets of the WebUI and of the panels that come with Cortico, for the style tests. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

export const list = (...globs: string[]): string[] => execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', ...globs], { encoding: 'utf8' }).split('\n').filter(Boolean);

const ENTRY = 'src/web/public/styles.css';
/** The WebUI's sheets in the order they apply: what the entry imports, then the entry. */
export const hostSheets = (): string[] => [
  ...[...readFileSync(ENTRY, 'utf8').matchAll(/@import "(\.[^"]+\.css)"/g)].map((m) => posix.join(posix.dirname(ENTRY), m[1]!)),
  ENTRY,
];
/** The sheets the built-in panels bring, each scoped to its own page. */
export const panelSheets = (): string[] => list('src/*', 'bots/*').filter((file) => /\/webui\/.*\.css$/.test(file) && !file.startsWith('src/web/'));
