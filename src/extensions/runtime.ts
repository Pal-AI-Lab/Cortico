/**
 * 将扩展的 cortico/<路径> 导入映射到框架 src/<路径>,cortico/bots/cormini/<路径> 映射到仓内 bots/cormini/<路径>。
 * bots/ 下其余的包是具体的 bot,不给引用。
 * 使用同步 module.registerHooks 与 tsx 的解析链协作；映射后继续调用下一个解析器，
 * 使最终 URL 与框架内部导入一致，保留共享模块实例。扩展须使用 type=module。
 * 上一版契约的包 import 改过名的模块时,路径先经 previous-contract.ts 换成新名。
 * 扩展包里的文件 import 内建 World 或内建 provider 模块的文件时照常解析,记进 builtin-imports.ts。
 * childExecArgv 保留父进程加载器并通过 --import 注册本模块，供引擎子进程使用。
 */
import { registerHooks } from 'node:module';
import { noteBuiltinImport } from './builtin-imports.ts';
import { FRAMEWORK_SPECIFIER } from './manifest.ts';
import { previousContractModulePath } from './previous-contract.ts';

const PREFIX = `${FRAMEWORK_SPECIFIER}/`;
/** `src/` 的 URL:本文件在 `src/extensions/`。 */
const SRC_URL = new URL('../', import.meta.url);
/** 别的 bot 包可以引用、继承的仓内 bot;路径里 `bots/<名>/` 之后的部分原样取。 */
export const PUBLIC_BOT = 'cormini';
const BOTS = 'bots/';
const BOTS_URL = new URL('../../bots/', import.meta.url);
const FLAG = Symbol.for('cortico.extensions.resolver');

/** `cortico/` 之后的路径对应的文件 URL。 */
function frameworkUrl(path: string): string {
  if (!path.startsWith(BOTS)) return new URL(path, SRC_URL).href;
  const rest = path.slice(BOTS.length);
  if (!rest.startsWith(`${PUBLIC_BOT}/`)) {
    throw new Error(`${PREFIX}${path} 不能引用:bots/ 下只有 ${PREFIX}${BOTS}${PUBLIC_BOT}/ 对扩展公开`);
  }
  return new URL(rest, BOTS_URL).href;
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
        noteBuiltinImport(mapped, specifier, context.parentURL);
        return next(frameworkUrl(mapped), context);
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
