/**
 * 将扩展的 cortico/<路径> 导入映射到框架 src/<路径>。
 * 使用同步 module.registerHooks 与 tsx 的解析链协作；映射后继续调用下一个解析器，
 * 使最终 URL 与框架内部导入一致，保留共享模块实例。扩展须使用 type=module。
 * 上一版契约的包 import 改过名的模块时,路径先经 previous-contract.ts 换成新名。
 * 扩展包里的文件 import {@link BLOCKED_FOR_EXTENSIONS} 里的路径时解析抛错,这个扩展加载失败。
 * childExecArgv 保留父进程加载器并通过 --import 注册本模块，供引擎子进程使用。
 */
import { registerHooks } from 'node:module';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalizedError } from '../core/language.ts';
import { importerPackage } from './importer.ts';
import { FRAMEWORK_SPECIFIER } from './manifest.ts';
import { previousContractModulePath } from './previous-contract.ts';
import { text } from './strings.ts';

const PREFIX = `${FRAMEWORK_SPECIFIER}/`;
/** `src/` 的 URL:本文件在 `src/extensions/`。 */
const SRC_URL = new URL('../', import.meta.url);
const FLAG = Symbol.for('cortico.extensions.resolver');

/**
 * 扩展不得 import 的框架路径,按 `cortico/` 之后的部分匹配:内建 World 的目录与内建 provider 模块的目录。
 * 发行版可以不带这些目录,import 了它们的扩展在那里找不到文件。`src/` 下其余路径对扩展开放。
 * `providers/openai-responses-compat/` 也是内建 provider 模块,还不在名单里:已发布的 provider 扩展继承它
 * `native.ts` 的 `ResponsesProvider`。这些导出移到 `providers/` 的公共部分、那些包改完之后加进名单。
 */
const BLOCKED_FOR_EXTENSIONS: readonly RegExp[] = [/^worlds\/[^/]+\//, /^providers\/llamacpp\//];

/** `path` 是 `cortico/` 之后的部分。 */
export function isBlockedForExtensions(path: string): boolean {
  return BLOCKED_FOR_EXTENSIONS.some((pattern) => pattern.test(path));
}

/** 重复注册无效。 */
export function registerFrameworkResolver(): void {
  const g = globalThis as unknown as Record<symbol, unknown>;
  if (g[FLAG]) return;
  g[FLAG] = true;
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith(PREFIX)) {
        const path = specifier.slice(PREFIX.length);
        const mapped = previousContractModulePath(path, context.parentURL) ?? path;
        const importer = isBlockedForExtensions(mapped) ? importerPackage(context.parentURL) : null;
        if (importer) {
          const file = relative(importer.dir, fileURLToPath(context.parentURL!)).split(sep).join('/');
          throw new LocalizedError((language) => text(language).importBlocked(importer.name ?? importer.dir, file, specifier));
        }
        return next(new URL(mapped, SRC_URL).href, context);
      }
      return next(specifier, context);
    },
  });
}

/** 本文件的 URL:`--import` 它就等于调了一次 {@link registerFrameworkResolver}。 */
export const RESOLVER_URL = import.meta.url;

/** 保留父进程加载器参数；未配置时补充 --import tsx，最后导入本模块注册解析钩子。 */
export function childExecArgv(): string[] {
  const inherited = process.execArgv.some((a) => /[\\/]tsx[\\/]|(^|\s)tsx$/.test(a))
    ? [...process.execArgv]
    : ['--import', 'tsx'];
  return [...inherited, '--import', RESOLVER_URL];
}

// --import 本模块时注册钩子。
registerFrameworkResolver();
