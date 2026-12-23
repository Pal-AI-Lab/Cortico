/**
 * 生成 npm 发布包 dist/package：框架源码、公开给别的 bot 继承的仓内 bot、发布清单、README 与 LICENSE。
 * 默认只生成目录;--pack 产出 tarball,--publish 发布,npm 标签按版本号取(`distTag`)。清单缺少源码用到的第三方包时退出码为 1。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readTextFile } from '../src/core/util.ts';
import { PUBLIC_BOT } from '../src/extensions/runtime.ts';

/** 发布包的名字;与扩展代码里 `cortico/<src 下路径>` 的前缀一致。 */
export const PACKAGE_NAME = 'cortico';

/**
 * 发布清单声明的依赖,覆盖 {@link contractEntries} 的闭包。TypeScript 会跟着相对 import 解析到
 * `src/web/` 的服务端类型与 WebUI 组件,所以带类型包的依赖连同 `@types/*` 一起声明。版本取自仓库根清单。
 */
export const PUBLISHED_DEPENDENCIES = [
  'bonjour-service',
  '@types/express',
  '@types/react',
  '@types/react-dom',
  '@types/tar-stream',
  '@types/ws',
  'express',
  'fflate',
  'react',
  'react-dom',
  'react-textarea-autosize',
  'tar-stream',
  'ws',
] as const;

/** 扩展的 WebUI 面板用框架的 UI 套件渲染,测试里也会加载它;模板不碰 WebUI,闭包追不到。 */
const HOST_ENTRIES = ['web/client/ui/index.ts'] as const;

/** 公开的仓内 bot 在包里与仓库里的目录,`cortico/bots/<名>/*` 解析到它。 */
const PUBLIC_BOT_DIR = `bots/${PUBLIC_BOT}`;

/** 发到 npm 的哪个标签:带预发布号的版本(`0.3.0-beta.1`)是 next,不带版本范围的安装装不到它;其余是 latest。 */
export function distTag(version: string): 'latest' | 'next' {
  return version.includes('-') ? 'next' : 'latest';
}

export interface RootPackageJson {
  version: string;
  description: string;
  author: string;
  license: string;
  repository: { type: string; url: string };
  engines: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

export interface PublishManifest {
  name: string;
  version: string;
  type: 'module';
  description: string;
  author: string;
  license: string;
  repository: { type: string; url: string };
  homepage: string;
  bugs: { url: string };
  keywords: string[];
  engines: Record<string, string>;
  exports: Record<string, string>;
  files: string[];
  dependencies: Record<string, string>;
}

const REPO_ROOT = resolve(import.meta.dirname, '..');
const STAGING_DIR = join(REPO_ROOT, 'dist', 'package');
const REPO_URL = 'https://github.com/Pal-AI-Lab/Cortico';

/** 发布清单。`./*` 把 `cortico/core/types.ts` 解析到包内的 `src/core/types.ts`,公开的 bot 另有自己的一条。 */
export function buildManifest(root: RootPackageJson): PublishManifest {
  const dependencies: Record<string, string> = {};
  for (const name of PUBLISHED_DEPENDENCIES) {
    const range = root.dependencies[name] ?? root.devDependencies[name];
    if (range === undefined) throw new Error(`仓库根清单里没有 ${name},无法确定发布依赖的版本范围`);
    dependencies[name] = range;
  }
  return {
    name: PACKAGE_NAME,
    version: root.version,
    type: 'module',
    description: root.description,
    author: root.author,
    license: root.license,
    repository: root.repository,
    homepage: `${REPO_URL}#readme`,
    bugs: { url: `${REPO_URL}/issues` },
    keywords: ['cortico', 'agent', 'persona', 'bot', 'framework', 'typescript'],
    engines: root.engines,
    exports: { './package.json': './package.json', [`./${PUBLIC_BOT_DIR}/*`]: `./${PUBLIC_BOT_DIR}/*`, './*': './src/*' },
    files: ['src', PUBLIC_BOT_DIR, 'README.md', 'LICENSE'],
    dependencies,
  };
}

const FROM_RE = /(?:^|[\s;])(?:import|export)\b[^'"]*?from\s*['"]([^'"]+)['"]/g;
const SIDE_EFFECT_RE = /(?:^|[\s;])import\s*['"]([^'"]+)['"]/g;

export function importSpecifiers(text: string): string[] {
  const specs: string[] = [];
  for (const m of text.matchAll(FROM_RE)) specs.push(m[1] as string);
  for (const m of text.matchAll(SIDE_EFFECT_RE)) specs.push(m[1] as string);
  return specs;
}

/** 目录下所有 `.ts` 文件里出现的 `cortico/<路径>` 说明符,去掉前缀后返回 src 下的相对路径。 */
export function corticoEntries(dir: string): string[] {
  const found = new Set<string>();
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) {
        for (const spec of importSpecifiers(readTextFile(full))) {
          if (spec.startsWith(`${PACKAGE_NAME}/`)) found.add(spec.slice(PACKAGE_NAME.length + 1));
        }
      }
    }
  };
  walk(dir);
  return [...found].sort();
}

/**
 * 扩展会走到的框架入口:模板用到的说明符、内建 provider 模块、公开的 bot 与 {@link HOST_ENTRIES};路径相对 `src/`。
 * 内建 provider 由 `providers/registry.ts` 按目录扫描动态 import,静态闭包追不到,这里照同一规则列出。
 */
export function contractEntries(repoRoot: string): string[] {
  const providersDir = join(repoRoot, 'src', 'providers');
  const providers = readdirSync(providersDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(providersDir, entry.name, 'index.ts')))
    .map((entry) => `providers/${entry.name}/index.ts`);
  return [...new Set([...corticoEntries(join(repoRoot, 'templates', 'extension')), ...providers, `../${PUBLIC_BOT_DIR}/index.ts`, ...HOST_ENTRIES])].sort();
}

/** 包名部分:`@scope/name/sub` 取 `@scope/name`,`name/sub` 取 `name`。 */
function packageOf(spec: string): string {
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] as string);
}

/** 从入口出发沿相对 import 求闭包,返回触及的源码文件与第三方包名。 */
export function importClosure(srcDir: string, entries: readonly string[]): { files: string[]; externals: string[] } {
  const seen = new Set<string>();
  const externals = new Set<string>();
  const queue = entries.map((e) => resolve(srcDir, e));
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    for (const spec of importSpecifiers(readTextFile(file))) {
      if (spec.startsWith('node:')) continue;
      if (spec.startsWith('.')) queue.push(resolve(dirname(file), spec));
      else if (spec.startsWith(`${PACKAGE_NAME}/bots/`)) queue.push(resolve(srcDir, '..', spec.slice(PACKAGE_NAME.length + 1)));
      else if (spec.startsWith(`${PACKAGE_NAME}/`)) queue.push(resolve(srcDir, spec.slice(PACKAGE_NAME.length + 1)));
      else externals.add(packageOf(spec));
    }
  }
  return { files: [...seen].sort(), externals: [...externals].sort() };
}

/** 闭包里出现但清单没声明的第三方包。`@types/*` 与它对应的包一起声明,不单独计入。 */
export function missingDependencies(manifest: PublishManifest, externals: readonly string[]): string[] {
  return externals.filter((name) => manifest.dependencies[name] === undefined);
}

function stage(manifest: PublishManifest): void {
  rmSync(STAGING_DIR, { recursive: true, force: true });
  mkdirSync(STAGING_DIR, { recursive: true });
  cpSync(join(REPO_ROOT, 'src'), join(STAGING_DIR, 'src'), { recursive: true });
  cpSync(join(REPO_ROOT, PUBLIC_BOT_DIR), join(STAGING_DIR, PUBLIC_BOT_DIR), { recursive: true });
  cpSync(join(REPO_ROOT, 'LICENSE'), join(STAGING_DIR, 'LICENSE'));
  cpSync(join(REPO_ROOT, 'scripts', 'package-readme.md'), join(STAGING_DIR, 'README.md'));
  writeFileSync(join(STAGING_DIR, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

function npm(args: string[]): number {
  const res = spawnSync('npm', args, { cwd: STAGING_DIR, stdio: 'inherit', shell: true });
  return res.status ?? 1;
}

async function main(): Promise<void> {
  const root = JSON.parse(readTextFile(join(REPO_ROOT, 'package.json'))) as RootPackageJson;
  const manifest = buildManifest(root);
  const { files, externals } = importClosure(join(REPO_ROOT, 'src'), contractEntries(REPO_ROOT));
  const missing = missingDependencies(manifest, externals);
  if (missing.length > 0) {
    console.error(`发布清单缺少扩展契约用到的依赖: ${missing.join(', ')}`);
    process.exit(1);
  }

  stage(manifest);
  console.log(`${manifest.name}@${manifest.version} → ${STAGING_DIR}`);
  console.log(`扩展契约闭包 ${files.length} 个文件,第三方依赖 ${externals.join(', ')}`);

  const argv = process.argv.slice(2);
  if (argv.includes('--pack')) process.exit(npm(['pack', '--pack-destination', join(REPO_ROOT, 'dist')]));
  if (argv.includes('--publish')) process.exit(npm(['publish', '--access', 'public', '--tag', distTag(manifest.version)]));
  console.log('加 --pack 产出 tarball,--publish 发布。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
