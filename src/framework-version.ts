/** 正在运行的 Cortico 的版本:代码根 package.json 的 `version`。装配框架的应用没有写版本时为 null。 */
import { join } from 'node:path';
import { repoRoot } from './paths.ts';
import { readTextFile } from './core/util.ts';

let cached: string | null | undefined;

export function frameworkVersion(): string | null {
  if (cached === undefined) {
    const { version } = JSON.parse(readTextFile(join(repoRoot(), 'package.json'))) as { version?: unknown };
    cached = typeof version === 'string' ? version : null;
  }
  return cached;
}

/** `major.minor.patch`;预发布号与构建号不看。认不出时为 null。 */
function release(version: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
  return match ? match.slice(1).map(Number) : null;
}

/** `engines.cortico` 只认 `>=x.y.z` 这一种写法,给出其中的版本;别的写法为 null。 */
export function minimumFramework(range: unknown): string | null {
  const match = typeof range === 'string' ? /^>=\s*(\S+)$/.exec(range.trim()) : null;
  return match && release(match[1]!) ? match[1]!.replace(/^v/, '') : null;
}

/** `version` 低于 `minimum`。预发布版按它的正式版号算:0.3.0-beta.1 满足 0.3.0。 */
export function isOlderFramework(version: string, minimum: string): boolean {
  const have = release(version);
  const need = release(minimum);
  if (!have || !need) return false;
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i]! < need[i]!;
  return false;
}
