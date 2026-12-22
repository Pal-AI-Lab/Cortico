/**
 * 发起 import 的文件属于哪个扩展包:从文件所在目录往上,最近一个带 cortico 块的 package.json 所在目录就是包根。
 * 一路没有这样的 package.json 时文件不属于扩展;框架自己的文件、仓内 bot 和装配框架的宿主都是这种情况。
 * 解析钩子在引擎子进程里也运行,那里没有装载器读到的包表,所以按磁盘上的 package.json 判断。
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTextFile } from '../core/util.ts';

export interface ImporterPackage {
  /** 包根目录。 */
  dir: string;
  /** package.json 的 `name`。 */
  name?: string;
  /** package.json 的 cortico 块。 */
  block: Record<string, unknown>;
}

/** 目录 → 它所属的扩展包;不属于扩展时为 null。 */
const byDir = new Map<string, ImporterPackage | null>();

function packageAt(dir: string): ImporterPackage | null {
  let raw: string;
  try {
    raw = readTextFile(join(dir, 'package.json'));
  } catch {
    return null;
  }
  const { name, cortico } = JSON.parse(raw) as { name?: unknown; cortico?: unknown };
  if (!cortico || typeof cortico !== 'object') return null;
  return { dir, ...(typeof name === 'string' ? { name } : {}), block: cortico as Record<string, unknown> };
}

export function importerPackage(parentURL: string | undefined): ImporterPackage | null {
  if (!parentURL?.startsWith('file:')) return null;
  const visited: string[] = [];
  let dir = dirname(fileURLToPath(parentURL));
  let result: ImporterPackage | null = null;
  for (;;) {
    const known = byDir.get(dir);
    if (known !== undefined) {
      result = known;
      break;
    }
    visited.push(dir);
    result = packageAt(dir);
    if (result) break;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  for (const seen of visited) byDir.set(seen, result);
  return result;
}
