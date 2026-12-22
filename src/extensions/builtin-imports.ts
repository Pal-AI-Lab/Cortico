/**
 * 扩展包里的文件 import 了框架内建实现的记录:内建 World 的目录与内建 provider 模块的目录。
 * 这些文件随框架改动,有的发行版不带它们;`src/` 下其余路径对扩展开放。import 照常解析,
 * 装载器把记录写进运行日志和扩展的 warning,`check:extension` 也列出来。
 */
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importerPackage } from './importer.ts';

/** 按 `cortico/` 之后的部分匹配。 */
const BUILTIN_IMPLEMENTATIONS: readonly RegExp[] = [
  /^worlds\/[^/]+\//,
  /^providers\/(?:llamacpp|openai-responses-compat)\//,
];

export function isBuiltinImplementation(path: string): boolean {
  return BUILTIN_IMPLEMENTATIONS.some((pattern) => pattern.test(path));
}

export interface BuiltinImport {
  /** 发起 import 的文件,相对包根。 */
  file: string;
  /** 包里写的路径,带 `cortico/`。 */
  specifier: string;
}

/** 包根目录(真实路径)→ 它的记录,同一个文件里的同一条路径只有一项。 */
const found = new Map<string, Map<string, BuiltinImport>>();
/** 本进程有装载器或检查脚本来读记录。引擎子进程里没有,那里直接写 stderr,由主进程记进日志。 */
let collected = false;

export function collectBuiltinImports(): void { collected = true; }

/** 解析钩子对每条 `cortico/` import 调一次;发起方不在扩展包里的不记。 */
export function noteBuiltinImport(path: string, specifier: string, parentURL: string | undefined): void {
  if (!isBuiltinImplementation(path)) return;
  const importer = importerPackage(parentURL);
  if (!importer) return;
  const file = relative(importer.dir, fileURLToPath(parentURL!)).split(sep).join('/');
  const known = found.get(importer.dir) ?? new Map<string, BuiltinImport>();
  found.set(importer.dir, known);
  const key = `${file} ${specifier}`;
  if (known.has(key)) return;
  known.set(key, { file, specifier });
  if (!collected) console.warn(`${importer.name ?? importer.dir}: ${file} imports ${specifier}, a file of a built-in World or provider`);
}

/** 到此刻为止这个包的记录;`pkgDir` 是真实路径。 */
export function builtinImportsOf(pkgDir: string): BuiltinImport[] {
  return [...found.get(pkgDir)?.values() ?? []];
}
