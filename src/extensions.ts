/**
 * 扩展是 extensions/ 下的 npm 包，manifest.kind 为 world、provider 或 bot。
 * 启动时读取直接依赖并分别校验 manifest、默认导出、id 命名空间与 WebUI 页前缀。
 * 单包失败不阻止其他包加载。ESM 模块不会在运行时替换:本进程加载过的包换了版本或卸载后重装,
 * 以及新装的 provider 包和 bot 包,重启进程后才加载;没加载过的 World 包装上即加载。
 * 清单里写了 `cortico.link` 的 World 包不进本进程:声明在子进程里取,本体由 `src/link/` 另起进程跑,装、更新、卸载都不用重启。
 * 仅导入 deployment.json 选定的 bot；其他 bot 包记为 idle，仓内同名 bot 优先。
 * 扩展包目录只读，避免修改 pnpm store 的硬链接文件；模板写入规则见 src/bot.ts。
 * 扩展提供包内相对产物路径，服务端校验后分配 URL，只提供已声明文件;文件内容在加载时读进内存。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CoreConfig, Logger } from './core/types.ts';
import { LocalizedError, type Language } from './core/language.ts';
import { readTextFile } from './core/util.ts';
import { retryBusy } from './core/fs-busy.ts';
import type { BotDefinition } from './bot.ts';
import type { WorldDefinition, WorldSection } from './world.ts';
import type { ProviderModule } from './providers/base.ts';
import type {
  ExtensionInfo,
  ExtensionInstallResult,
  ExtensionInstallTarget,
  ExtensionPackageDetail,
  ExtensionSearchHit,
  ExtensionUpdateResult,
} from './web/server.ts';
import {
  authorLanguage,
  EXTENSION_API_VERSIONS,
  EXTENSION_KEYWORDS,
  ICON_TYPES,
  parseExtensionManifest,
  type ExtensionWebUiAsset,
  type ExtensionKind,
  type ExtensionManifest,
  type ExtensionPackageJson,
} from './extensions/manifest.ts';
import { registerFrameworkResolver } from './extensions/runtime.ts';
import { builtinImportsOf, collectBuiltinImports } from './extensions/builtin-imports.ts';
import { adaptBotDefinition, adaptProviderModule, adaptWorldDefinition, isPreviousContract } from './extensions/previous-contract.ts';
import { text } from './extensions/strings.ts';
import { repoRoot } from './paths.ts';
import { readJsonObject } from './config-file.ts';
import { pageIdFor, type ContributingKind } from './web/shared/webui-protocol.ts';
import { describePackage } from './link/process.ts';
import { declarationProblem, LINK_VERSION, supportsLink, type LinkDeclaration } from './link/protocol.ts';
import { linkText } from './link/strings.ts';

export const EXTENSIONS_DIRNAME = 'extensions';

/** 每类扩展的 WebUI 页前缀。 */
export const EXTENSION_PAGE_KIND: Readonly<Record<ExtensionKind, ContributingKind>> = {
  world: 'world',
  provider: 'llm',
  bot: 'persona',
};

/** 一个已安装包在本进程的加载结果:启动时在磁盘上的每个包各一条,启动后装上并加载的 World 包追加在后。 */
export interface ExtensionRecord {
  name: string;
  /** extensions/package.json 里写的版本范围或 `link:` 路径。 */
  spec: string;
  /** 磁盘上的版本;node_modules 里没有这个包时为 null。 */
  version: string | null;
  description?: string;
  /** manifest 里的类别;package.json 解析不出 manifest 时缺席。 */
  kind?: ExtensionKind;
  /** 扩展声明的契约版本(`cortico.api`)。 */
  api?: number;
  /** `api` 是上一版契约,经 previous-contract.ts 加载。 */
  previousContract?: true;
  /** manifest 的 warning,按界面语言给。 */
  warnings?: (language: Language) => string[];
  /** 包声明了浏览器端产物(`cortico.webUiClient`)。 */
  webUiClient: boolean;
  /** 浏览器产物状态：none=未声明，served=文件可提供，missing=声明的文件不存在。 */
  webUi?: 'none' | 'served' | 'missing';
  loaded: boolean;
  /** bot 包装了但这份部署没引用它:没有 import,不算失败。 */
  idle?: true;
  /** 没装上的原因,按界面语言给。 */
  reason?: (language: Language) => string;
  /** 默认导出的 id:World id、provider id 或 bot id,按 kind 解释。 */
  worldId?: string;
  label?: string;
  /** 本体经 Link 在自己的进程里跑。 */
  linked?: true;
  /** 启动时直接给了目录,不在扩展目录里;不能更新和卸载。 */
  given?: true;
}

/** 一个经 Link 跑的 World 包:定义由 `LinkHost.local()` 给。 */
export interface LinkedPackage {
  pkgDir: string;
  decl: LinkDeclaration;
}

export interface ExtensionSet {
  dir: string;
  /** World ID → 取得它的包名;包后来导入失败也保留,卸载据此清掉那个 World 的启用配置。 */
  worldOwners: Record<string, string>;
  records: ExtensionRecord[];
  worlds: WorldDefinition<WorldSection>[];
  /** `worlds` 里经 Link 跑的那些,按 World id。 */
  linked: Map<string, LinkedPackage>;
  providers: ProviderModule[];
  /** 已加载的扩展里带浏览器端产物的那些;服务端据此分配 URL 并只发这几个文件。 */
  webUiAssets: ExtensionWebUiAsset[];
  /** 这份部署的 bot 来自扩展包时是它;仓内 bot 则缺席。 */
  bot?: ActiveBotPackage;
}

/** 启动器已经 import 过的那个 bot 包:包名与 `BotDefinition.id`。 */
export interface ActiveBotPackage {
  name: string;
  id: string;
}

/** 程序装在只读位置时(比如 macOS 的 .app),应用把它指到可写的目录。 */
export const EXTENSIONS_DIR_ENV = 'CORTICO_EXTENSIONS_DIR';

export function extensionsDir(repoRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env[EXTENSIONS_DIR_ENV] ?? '').trim();
  return raw ? resolve(raw) : join(repoRoot, EXTENSIONS_DIRNAME);
}

/** 读一份 package.json;清单可能被 Windows 的工具写成带 BOM 的文本。解析失败的错误带上文件路径。 */
function readPackageJson(file: string): ExtensionPackageJson | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readTextFile(file)) as ExtensionPackageJson;
  } catch (e) {
    throw new Error(`${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** 直接给的包目录里那个包的名字。 */
function givenName(pkgDir: string): string {
  const name = readPackageJson(join(pkgDir, 'package.json'))?.name;
  if (!name) throw new Error(`${pkgDir} 里没有带 name 的 package.json`);
  return name;
}

/** 读取 extensions/package.json 的直接依赖；目录不存在时返回空列表。 */
export function readInstalled(dir: string): Array<{ name: string; spec: string }> {
  const pkg = readPackageJson(join(dir, 'package.json'));
  return Object.entries(pkg?.dependencies ?? {}).map(([name, spec]) => ({ name, spec }));
}

/**
 * 包的 ESM 入口:`exports`(字符串或 `.` 条目的 import/default)→ `module` → `main` → index.js。
 * 只认这几层;更复杂的 exports 条件表由包在 `main` 里给一个平坦入口。
 */
export function resolveExtensionEntry(pkgDir: string, pkg: ExtensionPackageJson): string {
  const pick = (v: unknown): string | null => {
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      return pick(o['.'] ?? o.import ?? o.default ?? null);
    }
    return null;
  };
  const rel = pick(pkg.exports) ?? pkg.module ?? pkg.main ?? 'index.js';
  return join(pkgDir, rel);
}

export function isWorldDefinition(v: unknown): v is WorldDefinition<WorldSection> {
  if (!v || typeof v !== 'object') return false;
  const d = v as Record<string, unknown>;
  return typeof d.id === 'string' && d.id !== ''
    && typeof d.label === 'string'
    && typeof d.defaults === 'function'
    && typeof d.create === 'function';
}

export function isProviderModule(v: unknown): v is ProviderModule {
  if (!v || typeof v !== 'object') return false;
  const d = v as Record<string, unknown>;
  return typeof d.id === 'string' && d.id !== ''
    && typeof d.title === 'string'
    && Array.isArray(d.reasoningTiers)
    && Array.isArray(d.serviceTiers)
    && typeof d.create === 'function';
}

export function isBotDefinition(v: unknown): v is BotDefinition<CoreConfig> {
  if (!v || typeof v !== 'object') return false;
  const d = v as Record<string, unknown>;
  return typeof d.id === 'string' && d.id !== ''
    && typeof d.defaults === 'function'
    && typeof d.build === 'function';
}

const SHAPE_NEEDS: Readonly<Record<ExtensionKind, readonly [type: string, members: string]>> = {
  world: ['WorldDefinition', 'id / label / defaults() / create()'],
  provider: ['ProviderModule', 'id / title / reasoningTiers / serviceTiers / create()'],
  bot: ['BotDefinition', 'id / defaults() / build()'],
};

/** 默认导出与 `cortico.kind` 对不上时给作者的一句话。装载器与 `check:extension` 共用。 */
export function extensionShapeMismatch(kind: ExtensionKind, language: Language = 'zh'): string {
  return text(language).shapeMismatch(kind, ...SHAPE_NEEDS[kind]);
}

function extensionError(message: (t: ReturnType<typeof text>) => string, status?: number): LocalizedError {
  return new LocalizedError((language) => message(text(language)), status);
}

/** 占用中的扩展不能卸载;解除占用的办法随类型不同。 */
function inUse(kind: ExtensionKind | undefined): LocalizedError {
  return extensionError((t) => kind === 'provider' ? t.providerInUse : kind === 'bot' ? t.botInUse : t.worldInUse, 409);
}

function errorText(err: unknown, language: Language): string {
  if (err instanceof LocalizedError) return err.describe(language);
  return err instanceof Error ? err.message : String(err);
}

/** 解析包内相对路径；超出包目录或文件不存在时返回 null。 */
export function extensionPackageFile(pkgDir: string, relative: string): string | null {
  const abs = resolve(pkgDir, relative);
  if (!abs.startsWith(resolve(pkgDir) + sep)) return null;
  return existsSync(abs) ? abs : null;
}

/** 包声明的图标文件:`cortico.icon` 解析得出且文件在包目录里;否则 null,WebUI 显示默认头像。 */
export function extensionIconFile(pkgDir: string, pkg: ExtensionPackageJson): { file: string; type: string } | null {
  const parsed = parseExtensionManifest(pkg);
  const icon = parsed.ok ? parsed.manifest.icon : undefined;
  const file = icon ? extensionPackageFile(pkgDir, icon) : null;
  if (!icon || !file) return null;
  return { file, type: ICON_TYPES[icon.slice(icon.lastIndexOf('.')).toLowerCase()] };
}

// bot 包:定位与 import(启动器在装载其它扩展之前做)

export type BotPackageLocation =
  | { source: 'tree'; pkgDir: string; entry: string }
  | { source: 'extension'; name: string; pkgDir: string; entry: string; previousContract: boolean };

/**
 * `deployment.json` 的 `bot` 字段是包标识,两处找,仓内赢:`treeDir`(`bots/<bot>/`)下有
 * `index.ts` 就是仓内包;否则 `extensions/package.json` 的 dependencies 里有这个名字,且它的
 * manifest 是 `kind: "bot"`。`given` 是启动时直接给的包目录,排在扩展目录前面。都没有就报错,两处路径都列出来。
 */
export function locateBotPackage(repoRoot: string, ref: string, treeDir: string, given: readonly string[] = []): BotPackageLocation {
  const treeEntry = join(treeDir, 'index.ts');
  if (existsSync(treeEntry)) return { source: 'tree', pkgDir: treeDir, entry: treeEntry };
  const dir = extensionsDir(repoRoot);
  const at = given.find((candidate) => givenName(candidate) === ref);
  if (!at && !readInstalled(dir).some((p) => p.name === ref)) {
    throw new Error(`找不到 bot 代码包「${ref}」:仓内没有 ${treeEntry},${dir} 下也没装叫这个名字的扩展。`);
  }
  const pkgDir = at ?? join(dir, 'node_modules', ...ref.split('/'));
  const pkg = readPackageJson(join(pkgDir, 'package.json'));
  if (!pkg) throw new Error(`扩展「${ref}」登记在 ${dir} 的 package.json 里,但 node_modules 里没有它;在 extensions/ 下重新安装一次。`);
  const parsed = parseExtensionManifest(pkg);
  if (!parsed.ok) throw new Error(`扩展「${ref}」装不上: ${parsed.reasons.join(';')}`);
  if (parsed.manifest.kind !== 'bot') {
    throw new Error(`「${ref}」是 ${parsed.manifest.kind} 类扩展,不是 bot 包;deployment.json 的 bot 字段要指向 cortico.kind 为 "bot" 的包。`);
  }
  return {
    source: 'extension', name: ref, pkgDir, entry: resolveExtensionEntry(pkgDir, pkg),
    previousContract: isPreviousContract(parsed.manifest.kind, parsed.manifest.api),
  };
}

/**
 * import 定位到的 bot 包并校验默认导出。扩展来源的 bot 其 id 不得与仓内 `bots/` 任一目录同名:
 * WebUI 按 `persona:<id>` 找面板产物,构建产物表里同 key 的仓内页优先,撞名会拿到仓内那份面板。
 */
export async function importBotDefinition(
  location: BotPackageLocation,
  opts: { treeHas: (id: string) => boolean },
): Promise<BotDefinition<CoreConfig>> {
  registerFrameworkResolver();
  collectBuiltinImports();
  importedPackageDirs.add(realpathSync(location.pkgDir));
  const mod = (await import(pathToFileURL(location.entry).href)) as { default?: unknown };
  if (!isBotDefinition(mod.default)) {
    throw new Error(location.source === 'tree'
      ? `${location.entry} 没有默认导出一个 BotDefinition`
      : `扩展「${location.name}」${extensionShapeMismatch('bot')}`);
  }
  if (location.source === 'extension' && opts.treeHas(mod.default.id)) {
    throw new Error(`扩展「${location.name}」的 bot id「${mod.default.id}」与仓内 bots/${mod.default.id}/ 撞名;WebUI 面板产物按 persona:<id> 找,会拿到仓内那份。换一个 id。`);
  }
  return location.source === 'extension' && location.previousContract ? adaptBotDefinition(mod.default) : mod.default;
}

const WORLD_OWNERS_FILE = 'world-owners.json';

/**
 * 读 `extensions/world-owners.json`;文件坏了回 null,非字符串的值丢掉。这份记录只用于卸载时清配置,
 * 读不出就按没有记录处理,不挡启动。
 */
function readWorldOwners(file: string, log?: Logger): Record<string, string> | null {
  let raw: Record<string, unknown>;
  try {
    raw = readJsonObject(file);
  } catch {
    log?.warn(`World 归属记录读不出,按空表重写: ${file}`);
    return null;
  }
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

/** 整份替换,一次 rename;写不进只记警告,下次启动再写。 */
function writeWorldOwners(file: string, owners: Record<string, string>, log?: Logger): void {
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(owners, null, 2)}\n`, 'utf8');
    retryBusy(() => renameSync(tmp, file));
  } catch (error) {
    rmSync(tmp, { force: true });
    log?.warn(`World 归属记录没写进 ${file}`, { error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * 本进程 import 过代码的包目录,记真实路径:`node_modules/<包>` 是指向 pnpm store 或本机源码目录的链接,
 * ESM 模块缓存按真实路径记模块。启动后装上的包,目录在这里的不再 import。
 */
const importedPackageDirs = new Set<string>();

/** 一个包的加载结果,由调用方并进 `ExtensionSet`。 */
interface PackageLoad {
  record: ExtensionRecord;
  world?: WorldDefinition<WorldSection>;
  linked?: LinkedPackage;
  provider?: ProviderModule;
  webUiAsset?: ExtensionWebUiAsset;
}

interface PackageLoadOptions {
  /** 各类已占用的 id;加载成功的包把自己的 id 加进去。 */
  taken: Record<Exclude<ExtensionKind, 'bot'>, Set<string>>;
  activeBot?: ActiveBotPackage;
  /** 只收经 Link 跑的 World 包,别的不加载。 */
  linkedOnly?: boolean;
  log?: Logger;
}

/** 清单声明的 Link 版本本框架认得、契约又是当前这一版的 World 包另起进程跑。 */
function runsLinked({ kind, api, link }: ExtensionManifest): boolean {
  return kind === 'world' && link !== undefined && supportsLink(link) && !isPreviousContract(kind, api);
}

/** 装配层要的定义在 `createBot` 里换成 `LinkHost.local()` 的那份;在那之前只用得到这几项。 */
function linkedShell(decl: LinkDeclaration): WorldDefinition<WorldSection> {
  return {
    id: decl.id, label: decl.label,
    defaults: () => structuredClone(decl.defaults),
    create: () => { throw new Error(`「${decl.label}」要由 LinkHost 起`); },
  };
}

const LINK_CACHE_DIRNAME = '.link';
/** 不是从 registry 装的包,同一个版本号下内容会变。 */
const LOCAL_SPEC = /^(?:link|file|workspace):/;

/** 取一个包的声明;起子进程要几秒,从 registry 装的按版本号存着。 */
async function linkDeclaration(dir: string, pkg: { name: string; spec: string; version?: string }, pkgDir: string): Promise<LinkDeclaration> {
  if (LOCAL_SPEC.test(pkg.spec) || !pkg.version) return describePackage(pkgDir);
  const file = join(dir, LINK_CACHE_DIRNAME, `${pkg.name.replace('/', '+')}@${pkg.version}.json`);
  if (existsSync(file)) {
    const cached = JSON.parse(readTextFile(file)) as { link: string; decl: LinkDeclaration };
    if (cached.link === LINK_VERSION) return cached.decl;
  }
  const decl = await describePackage(pkgDir);
  mkdirSync(join(dir, LINK_CACHE_DIRNAME), { recursive: true });
  writeFileSync(file, JSON.stringify({ link: LINK_VERSION, decl }), 'utf8');
  return decl;
}

/** 校验并 import 一个已装的包;启动时与启动后追加走同一套检查,拒绝的原因写在 `record.reason`。 */
async function loadPackage(
  dir: string, { name, spec, at }: { name: string; spec: string; /** 包目录;缺省在 `dir` 的 node_modules 下。 */ at?: string }, opts: PackageLoadOptions,
): Promise<PackageLoad> {
  const pkgDir = at ?? join(dir, 'node_modules', ...name.split('/'));
  const pkg = readPackageJson(join(pkgDir, 'package.json'));
  const record: ExtensionRecord = {
    name,
    spec,
    version: pkg?.version ?? null,
    webUiClient: false,
    loaded: false,
    ...(at ? { given: true as const } : {}),
    ...(pkg?.description ? { description: pkg.description } : {}),
  };
  if (!pkg) {
    record.reason = (language) => text(language).notInNodeModules;
    return { record };
  }
  const parsed = parseExtensionManifest(pkg);
  for (const warning of parsed.warnings) opts.log?.warn(`扩展 manifest: ${name} — ${warning}`);
  if (!parsed.ok) {
    record.reason = (language) => {
      const result = parseExtensionManifest(pkg, language);
      return result.ok ? '' : result.reasons.join(' ');
    };
    return { record };
  }
  const { kind, api, webUiClient, webUiStyle } = parsed.manifest;
  record.kind = kind;
  record.api = api;
  const previousContract = isPreviousContract(kind, api);
  if (previousContract) record.previousContract = true;
  if (parsed.warnings.length) record.warnings = (language) => parseExtensionManifest(pkg, language).warnings;
  record.webUiClient = webUiClient !== undefined;

  // 缺少面板产物不阻止定义加载。
  const jsFile = webUiClient === undefined ? null : extensionPackageFile(pkgDir, webUiClient);
  record.webUi = webUiClient === undefined ? 'none' : jsFile ? 'served' : 'missing';
  if (webUiClient !== undefined && !jsFile) {
    opts.log?.warn(`扩展声明的 WebUI 产物不在: ${name} — ${webUiClient}`);
  }
  const cssFile = webUiStyle !== undefined && jsFile ? extensionPackageFile(pkgDir, webUiStyle) : null;
  if (webUiStyle !== undefined && jsFile && !cssFile) {
    opts.log?.warn(`扩展声明的 WebUI 样式不在,面板按无样式发: ${name} — ${webUiStyle}`);
  }

  const assetFor = (id: string): { webUiAsset?: ExtensionWebUiAsset } => jsFile ? {
    webUiAsset: {
      pageId: pageIdFor(EXTENSION_PAGE_KIND[kind], id),
      packageName: name,
      version: pkg.version ?? '0',
      jsFile,
      jsBytes: readFileSync(jsFile),
      ...(cssFile ? { cssFile, cssBytes: readFileSync(cssFile) } : {}),
    },
  } : {};

  const linked = runsLinked(parsed.manifest);
  if (opts.linkedOnly && !linked) {
    record.reason = (language) => text(language).needsLink;
    return { record };
  }

  if (kind === 'bot') {
    if (opts.activeBot?.name !== name) {
      record.idle = true;
      return { record };
    }
    record.worldId = opts.activeBot.id;
    record.loaded = true;
    return { record, ...assetFor(opts.activeBot.id) };
  }

  if (linked) {
    let decl: LinkDeclaration;
    try {
      decl = await linkDeclaration(dir, { name, spec, version: pkg.version }, pkgDir);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      record.reason = (language) => text(language).importFailed(detail);
      opts.log?.warn(`扩展的声明没有取到: ${name}`, { error: detail });
      return { record };
    }
    const problem = declarationProblem(decl);
    if (problem) {
      record.reason = (language) => linkText(language).badDeclaration(problem);
      return { record };
    }
    record.linked = true;
    record.worldId = decl.id;
    if (opts.taken.world.has(decl.id)) {
      record.reason = (language) => text(language).worldIdTaken(decl.id);
      opts.log?.warn(`World id 已被占用,扩展未加载: ${name}`, { id: decl.id });
      return { record };
    }
    opts.taken.world.add(decl.id);
    record.label = decl.label;
    record.loaded = true;
    return { record, world: linkedShell(decl), linked: { pkgDir, decl }, ...assetFor(decl.id) };
  }

  const entry = resolveExtensionEntry(pkgDir, pkg);
  const realDir = realpathSync(pkgDir);
  importedPackageDirs.add(realDir);
  let exported: unknown;
  try {
    exported = ((await import(pathToFileURL(entry).href)) as { default?: unknown }).default;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    record.reason = (language) => text(language).importFailed(detail);
    opts.log?.warn(`扩展导入失败: ${name}`, { entry, error: detail });
    return { record };
  } finally {
    for (const found of builtinImportsOf(realDir)) opts.log?.warn(`扩展引用了内建实现的文件: ${name}`, { ...found });
  }

  if (kind === 'world') {
    if (!isWorldDefinition(exported)) {
      record.reason = (language) => extensionShapeMismatch('world', language);
      return { record };
    }
    const { id } = exported;
    record.worldId = id;
    if (opts.taken.world.has(id)) {
      record.reason = (language) => text(language).worldIdTaken(id);
      opts.log?.warn(`World id 已被占用,扩展未加载: ${name}`, { id });
      return { record };
    }
    opts.taken.world.add(id);
    record.label = exported.label;
    record.loaded = true;
    return { record, world: previousContract ? adaptWorldDefinition(exported) : exported, ...assetFor(id) };
  }
  if (!isProviderModule(exported)) {
    record.reason = (language) => extensionShapeMismatch('provider', language);
    return { record };
  }
  const { id } = exported;
  record.worldId = id;
  if (opts.taken.provider.has(id)) {
    record.reason = (language) => text(language).providerIdTaken(id);
    opts.log?.warn(`供应商 id 已被占用,扩展未加载: ${name}`, { id });
    return { record };
  }
  opts.taken.provider.add(id);
  record.label = exported.title;
  record.loaded = true;
  return { record, provider: previousContract ? await adaptProviderModule(exported) : exported, ...assetFor(id) };
}

/**
 * 加载扩展 World 与 provider；id 与内建冲突时拒绝，扩展间重名时保留先加载项。
 * 两个 kind 使用独立命名空间。activeBot 已由启动器导入，此处只标记 loaded，其他 bot 记 idle。
 */
export async function loadExtensions(
  repoRoot: string,
  opts: {
    reserved?: Iterable<string>; reservedProviders?: Iterable<string>;
    /** 扩展目录;缺省见 `extensionsDir()`。 */
    dir?: string;
    /** 另外加载这些目录里的扩展包;扩展目录里同名的不加载。 */
    given?: readonly string[];
  } & Pick<PackageLoadOptions, 'activeBot' | 'linkedOnly' | 'log'> = {},
): Promise<ExtensionSet> {
  registerFrameworkResolver();
  collectBuiltinImports();
  const dir = opts.dir ?? extensionsDir(repoRoot);
  const taken: PackageLoadOptions['taken'] = {
    world: new Set(opts.reserved ?? []),
    provider: new Set(opts.reservedProviders ?? []),
  };
  const reservedWorlds = new Set(taken.world);
  const records: ExtensionRecord[] = [];
  const worlds: WorldDefinition<WorldSection>[] = [];
  const linked = new Map<string, LinkedPackage>();
  const providers: ProviderModule[] = [];
  const webUiAssets: ExtensionWebUiAsset[] = [];
  const ownersFile = join(dir, WORLD_OWNERS_FILE);
  const priorOwners = readWorldOwners(ownersFile, opts.log);
  const given = (opts.given ?? []).map((at) => ({ name: givenName(at), spec: `link:${at}`, at }));
  const names = new Set(given.map(({ name }) => name));
  for (const installed of [...given, ...readInstalled(dir).filter(({ name }) => !names.has(name))]) {
    const load = await loadPackage(dir, installed, { taken, activeBot: opts.activeBot, linkedOnly: opts.linkedOnly, log: opts.log });
    records.push(load.record);
    if (load.world) worlds.push(load.world);
    if (load.linked) linked.set(load.linked.decl.id, load.linked);
    if (load.provider) providers.push(load.provider);
    if (load.webUiAsset) webUiAssets.push(load.webUiAsset);
  }
  const worldOwners: Record<string, string> = Object.create(null);
  const installed = new Set(records.map(record => record.name));
  for (const [id, name] of Object.entries(priorOwners ?? {})) {
    if (installed.has(name) && !reservedWorlds.has(id)) worldOwners[id] = name;
  }
  for (const record of records) {
    if (record.loaded && record.kind === 'world' && record.worldId) worldOwners[record.worldId] = record.name;
  }
  if (!priorOwners || JSON.stringify(priorOwners) !== JSON.stringify(worldOwners)) writeWorldOwners(ownersFile, worldOwners, opts.log);
  const bot = opts.activeBot && records.some((r) => r.loaded && r.kind === 'bot') ? opts.activeBot : undefined;
  return { dir, records, worldOwners, worlds, linked, providers, webUiAssets, ...(bot ? { bot } : {}) };
}

// 装卸与搜索(WebUI 那一面)

/** npm 包名。与 npm 自己的校验同形;不含任何 shell 元字符。 */
export const PACKAGE_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
/**
 * 版本或 dist-tag。`^` `~` `*` 之外的范围符号(`>=` `||`)不收:它们在 cmd.exe 里是
 * 重定向与管道,而 Windows 上 corepack 只能经 shell 起。
 */
const VERSION_SPEC = /^[0-9a-zA-Z.^~*+-]{1,64}$/;

/** 比较 npm 的标准 SemVer；无法比较时不猜测是否有更新。 */
function newerVersion(latest: string, installed: string): boolean | null {
  const parse = (value: string) => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value);
  const a = parse(latest);
  const b = parse(installed);
  if (!a || !b) return null;
  for (let i = 1; i <= 3; i++) {
    const left = BigInt(a[i]);
    const right = BigInt(b[i]);
    if (left !== right) return left > right;
  }
  if (!a[4] && !b[4]) return false;
  if (!a[4]) return true;
  if (!b[4]) return false;
  const left = a[4].split('.');
  const right = b[4].split('.');
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] === right[i]) continue;
    const xNumeric = /^(0|[1-9]\d*)$/.test(left[i]);
    const yNumeric = /^(0|[1-9]\d*)$/.test(right[i]);
    if (xNumeric && yNumeric) return BigInt(left[i]) > BigInt(right[i]);
    if (xNumeric !== yNumeric) return !xNumeric;
    return left[i] > right[i];
  }
  return left.length > right.length;
}
/**
 * 一次失败的请求:`<主机>: <错误> (<cause 的错误码>: <cause 的说明>)`。undici 的错误文本固定是
 * `fetch failed`,出错的原因(证书不符、连接被拒、超时)只在 cause 里。
 */
export function fetchFailure(url: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const cause = err instanceof Error ? err.cause : undefined;
  const code = (cause as { code?: unknown } | undefined)?.code;
  const detail = cause instanceof Error ? [typeof code === 'string' ? code : '', cause.message].filter(Boolean).join(': ') : '';
  return `${new URL(url).host}: ${message}${detail ? ` (${detail})` : ''}`;
}

/** extensions/ 里的 npm 配置文件;`pnpm add` 与 `pnpm config get` 在这个目录跑,都读它。 */
const NPMRC = '.npmrc';
/**
 * 有它 pnpm 把 extensions/ 当作独立的工作区根:不并进外层仓库的工作区,读这里的 `allowBuilds` 与
 * pnpm 自己追加的 `minimumReleaseAgeExclude`。
 */
const WORKSPACE_FILE = 'pnpm-workspace.yaml';
/** 构建脚本被跳过时 pnpm 照常退出 0;跳过的包由 `pendingBuilds()` 读出再处理。 */
const LENIENT_BUILDS = '--config.strict-dep-builds=false';

/** pnpm-workspace.yaml 顶层 `allowBuilds:` 下的各项与所在行号;作用域包名带引号。 */
function allowBuildsEntries(lines: readonly string[]): Array<{ line: number; indent: string; quote: string; name: string; value: string }> {
  const start = lines.findIndex((l) => /^allowBuilds:\s*$/.test(l));
  if (start < 0) return [];
  const entries = [];
  for (let i = start + 1; i < lines.length && /^\s/.test(lines[i]); i++) {
    const m = /^(\s+)(['"]?)(.+?)\2:\s*(.*?)\s*$/.exec(lines[i]);
    if (m) entries.push({ line: i, indent: m[1], quote: m[2], name: m[3], value: m[4] });
  }
  return entries;
}

/**
 * `allowBuilds` 里待定的值。pnpm 只在交互安装时给构建脚本被跳过的包写它;Cortico 起的 pnpm 不是交互的,
 * 由 `install()` 补写。
 */
const UNDECIDED_BUILD = 'set this to true or false';

/**
 * pnpm 在 node_modules/.modules.yaml(内容是 JSON)的 `ignoredBuilds` 里记下构建脚本被跳过的包,条目形如
 * `name@version`。文件缺失或读不出时为空。
 */
function ignoredBuilds(dir: string): string[] {
  const file = join(dir, 'node_modules', '.modules.yaml');
  if (!existsSync(file)) return [];
  let state: { ignoredBuilds?: unknown };
  try { state = JSON.parse(readTextFile(file)) as typeof state; } catch { return []; }
  if (!Array.isArray(state.ignoredBuilds)) return [];
  return state.ignoredBuilds.filter((e): e is string => typeof e === 'string').map((e) => /^(@?[^@]+)@/.exec(e)?.[1] ?? e);
}

/**
 * 构建脚本被跳过、还没定下的包名:`allowBuilds` 里值既不是 true 也不是 false 的,加上 `ignoredBuilds` 里
 * `allowBuilds` 还没有这一项的。
 */
function pendingBuilds(dir: string): string[] {
  const file = join(dir, WORKSPACE_FILE);
  const entries = existsSync(file) ? allowBuildsEntries(readTextFile(file).split(/\r?\n/)) : [];
  const undecided = entries.filter(({ value }) => value !== 'true' && value !== 'false').map(({ name }) => name);
  const unrecorded = ignoredBuilds(dir).filter((name) => !entries.some((e) => e.name === name));
  return [...new Set([...undecided, ...unrecorded])];
}

/** 把这些包在 `allowBuilds` 里的值写成 `value`,没有这一项的加上,其余行原样写回。 */
function setAllowBuilds(dir: string, names: readonly string[], value: string): void {
  if (!names.length) return;
  const file = join(dir, WORKSPACE_FILE);
  const raw = readTextFile(file);
  const lines = raw.split(/\r?\n/);
  const entries = allowBuildsEntries(lines);
  for (const { line, indent, quote, name } of entries) {
    if (names.includes(name)) lines[line] = `${indent}${quote}${name}${quote}: ${value}`;
  }
  const indent = entries[0]?.indent ?? '  ';
  const added = names.filter((name) => !entries.some((e) => e.name === name))
    .map((name) => `${indent}${name.startsWith('@') ? `'${name}'` : name}: ${value}`);
  const start = lines.findIndex((l) => /^allowBuilds:\s*$/.test(l));
  if (start >= 0) {
    lines.splice(start + 1, 0, ...added);
  } else {
    while (lines.at(-1) === '') lines.pop();
    lines.push('allowBuilds:', ...added, '');
  }
  writeFileSync(file, lines.join(raw.includes('\r\n') ? '\r\n' : '\n'), 'utf8');
}
/** Cortico 自己 package.json 的 `packageManager`;发布到 npm 的 cortico 包没有这个字段。 */
function corticoPackageManager(): string | undefined {
  const { packageManager } = JSON.parse(readTextFile(join(repoRoot(), 'package.json'))) as { packageManager?: unknown };
  return typeof packageManager === 'string' ? packageManager : undefined;
}
/** .npmrc 里设默认源的那一行;`@scope:registry=` 不算。 */
const REGISTRY_LINE = /^\s*registry\s*=(.*)$/;

/** 本地目录。排除 `%` `!` `"` 与重定向符,其余交给引号。 */
const LOCAL_PATH = /^[A-Za-z0-9_.\-/:\\ ~]{1,512}$/;

export type PackageManagerRunner = (args: string[], cwd: string) => Promise<{ code: number; output: string }>;

/** Windows 通过 shell 调用 corepack 的 .cmd 文件，参数逐个加引号。 */
export const runPnpm: PackageManagerRunner = (args, cwd) => new Promise((done, fail) => {
  const viaShell = process.platform === 'win32';
  const argv = ['pnpm', ...args].map((a) => (viaShell ? `"${a}"` : a));
  const child = spawn('corepack', argv, {
    cwd,
    shell: viaShell,
    windowsHide: true,
    env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.on('error', fail);
  child.on('close', (code) => done({ code: code ?? -1, output }));
});

interface RegistrySearchResponse {
  objects?: Array<{
    package?: {
      name?: string;
      version?: string;
      description?: string;
      keywords?: string[];
      date?: string;
      license?: string;
      links?: { npm?: string; homepage?: string; repository?: string };
      publisher?: { username?: string };
      maintainers?: Array<{ username?: string }>;
    };
    /** 被依赖的包数。热门包回字符串,新包回数字。 */
    dependents?: number | string;
  }>;
  total?: number;
}

/** registry 的包文档(`GET /<name>`)。只列我们要读的字段。 */
interface RegistryPackument {
  'dist-tags'?: Record<string, string>;
  versions?: Record<string, ExtensionPackageJson & {
    license?: string;
    deprecated?: string;
    /** npm 首次走 staged publishing 时自动占位的版本(`0.0.0-stage`)带这个字段 */
    stub?: unknown;
    engines?: Record<string, string>;
    os?: string[];
    maintainers?: Array<{ username?: string; name?: string }>;
    _npmUser?: { name?: string };
    dist?: { unpackedSize?: number; fileCount?: number };
    homepage?: string;
    bugs?: { url?: string } | string;
    repository?: { url?: string } | string;
  }>;
  /** `created`、`modified` 和每个版本号各一条发布时间 */
  time?: Record<string, string>;
}

/** 一页取满 250:registry 的上限(传更大也只回 250)。 */
const SEARCH_PAGE_SIZE = 250;
/**
 * 最多翻四页。`keywords:` 过滤后的全集现在是个位数;真涨到一千条,说明关键字被滥用,
 * 再往后翻的也不是操作员要找的包。
 */
const SEARCH_MAX_HITS = 1000;

/**
 * npm 官方的下载统计。镜像 registry 没有这套数,不论安装走哪个 registry 都问这里。
 * 合批查询一次至多 128 个包、区间至多 365 天,且不收带 scope 的包名;单包查询的区间超过 18 个月会被截短。
 */
const DOWNLOADS_API = 'https://api.npmjs.org/downloads/point';
const DOWNLOADS_BULK_MAX = 128;
const DOWNLOADS_WINDOW_DAYS = 365;
/**
 * 搜索列表要等下载统计回来才出。实测一次统计请求 0.2–0.3 秒;连不上 api.npmjs.org 的机器
 * (registry 走镜像、npm 主站被挡)会卡到系统的连接超时,三秒没回就不要这一项。
 */
const DOWNLOADS_TIMEOUT_MS = 3000;
/** npm 下载统计的第一天,更早没有数据。 */
const DOWNLOADS_EPOCH = '2015-01-10';

/**
 * registry 给的仓库地址是 npm 规范化过的 `git+https://….git`:浏览器不认这个 scheme。
 * 收成可点的 https；认不出形状就原样返回，让操作员自己看。
 */
export function repositoryWebUrl(raw: string): string {
  let url = raw.trim().replace(/^git\+/, '').replace(/^git:\/\//, 'https://');
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/.exec(url);
  if (ssh) url = `https://${ssh[1]}/${ssh[2]}`;
  url = url.replace(/\.git$/, '');
  return /^https?:\/\//.test(url) ? url : raw;
}

/** `{ url }` 或裸串两种写法都收。 */
function urlOf(v: { url?: string } | string | undefined): string | undefined {
  const raw = typeof v === 'string' ? v : v?.url;
  return raw && raw.trim() ? raw.trim() : undefined;
}

/** package.json 的 author,只取名字。 */
export function packageAuthor(pkg: ExtensionPackageJson): string | undefined {
  // the string form is "Name <email> (url)"
  return (typeof pkg.author === 'string' ? pkg.author.match(/^[^(<]*/)![0].trim() : pkg.author?.name) || undefined;
}

/** 本机 package.json 里详情页显示的字段,与 npm 包文档同形;不联网就能给出。显示名按 `authorLanguage` 取 `locales`。 */
export function packageMetadata(pkg: ExtensionPackageJson, language: Language): Partial<ExtensionPackageDetail> {
  const parsed = parseExtensionManifest(pkg);
  const displayName = parsed.ok ? parsed.manifest.locales?.[authorLanguage(language)]?.displayName ?? parsed.manifest.displayName : undefined;
  const repository = urlOf(pkg.repository);
  const bugs = urlOf(pkg.bugs);
  return {
    ...(displayName ? { displayName } : {}),
    ...(pkg.description ? { description: pkg.description } : {}),
    ...(pkg.license ? { license: pkg.license } : {}),
    ...(pkg.engines?.node ? { engines: pkg.engines.node } : {}),
    dependencies: Object.keys(pkg.dependencies ?? {}),
    ...(pkg.keywords?.length ? { keywords: pkg.keywords } : {}),
    links: {
      ...(repository ? { repository: repositoryWebUrl(repository) } : {}),
      ...(pkg.homepage ? { homepage: pkg.homepage } : {}),
      ...(bugs ? { bugs } : {}),
    },
  };
}

export interface ExtensionManagerOptions {
  run?: PackageManagerRunner;
  /** 搜索、详情与检查更新用的 registry;缺省取 pnpm 安装时用的那个(`pnpm config get registry`)。 */
  registry?: string;
  fetchJson?: (url: string) => Promise<unknown>;
  /** 随框架提供的 World 与 provider,与已装的包列在一起;不能卸载。 */
  builtins?: (language: Language) => ExtensionInfo[];
  /** 补上本进程的运行状态(`enabled`、`hidden`)与 `language` 下的 World 名;已装包与内建条目都经过它。 */
  decorate?: (item: ExtensionInfo, language: Language) => ExtensionInfo;
  /** Serializes World package removal with its activation lifecycle. */
  removeWorld?: (id: string, remove: () => Promise<string>) => Promise<string>;
  /** Withdraws a provider module while excluding new endpoint creation. */
  removeProvider?: (id: string, remove: () => Promise<string>) => Promise<string>;
  /** 把启动后加载的 World 定义登记进装配。缺席时启动后装上的包都等重启进程才加载。 */
  addWorld?: (definition: WorldDefinition<WorldSection>, language: Language) => Promise<void>;
  /** 装配里现有的 World id;启动后装上的 World 包与其中一个同名时不加载。 */
  takenWorldIds?: () => Iterable<string>;
  /** 换上同一个 World 的新版定义;只用于经 Link 跑的包。 */
  replaceWorld?: (definition: WorldDefinition<WorldSection>, language: Language) => Promise<void>;
  /** 只装得了经 Link 跑的 World 包;Hub 用。 */
  linkedOnly?: boolean;
}

/**
 * 扩展管理接口；安装与卸载串行执行，避免并发修改同一依赖目录。
 * `booted` 是本进程的加载结果:`install()` 把启动后加载的 World 包并进去,其余条目停在启动时。
 */
export class ExtensionManager {
  private readonly dir: string;
  private readonly run: PackageManagerRunner;
  /** 首次查询 registry 时解析,解析成功后本进程内不再变。 */
  private registryUrl: Promise<string> | null;
  private readonly fetchJson: (url: string) => Promise<unknown>;
  private active: Promise<unknown> | null = null;
  private closing = false;
  private readonly uninstalled = new Set<string>();
  private readonly builtins?: (language: Language) => ExtensionInfo[];
  private readonly decorate?: (item: ExtensionInfo, language: Language) => ExtensionInfo;
  private readonly removeWorld?: ExtensionManagerOptions['removeWorld'];
  private readonly removeProvider?: ExtensionManagerOptions['removeProvider'];
  private readonly addWorld?: ExtensionManagerOptions['addWorld'];
  private readonly takenWorldIds?: ExtensionManagerOptions['takenWorldIds'];
  private readonly replaceWorld?: ExtensionManagerOptions['replaceWorld'];
  private readonly linkedOnly: boolean;

  constructor(
    private readonly repoRoot: string,
    private readonly booted: ExtensionSet,
    opts: ExtensionManagerOptions = {},
  ) {
    this.dir = booted.dir;
    this.run = opts.run ?? runPnpm;
    this.builtins = opts.builtins;
    this.decorate = opts.decorate;
    this.removeWorld = opts.removeWorld;
    this.removeProvider = opts.removeProvider;
    this.addWorld = opts.addWorld;
    this.takenWorldIds = opts.takenWorldIds;
    this.replaceWorld = opts.replaceWorld;
    this.linkedOnly = opts.linkedOnly ?? false;
    this.registryUrl = opts.registry ? Promise.resolve(opts.registry.replace(/\/$/, '')) : null;
    this.fetchJson = opts.fetchJson ?? (async (url) => {
      let res: Response;
      try { res = await fetch(url); } catch (err) { throw new Error(fetchFailure(url, err)); }
      if (!res.ok) throw new Error(`${new URL(url).host}: ${res.status} ${res.statusText}`);
      // 读正文时断线报 `terminated`,原因同样只在 cause 里
      try { return await res.json(); } catch (err) { throw new Error(fetchFailure(url, err)); }
    });
  }

  /**
   * 安装走的 registry:和 `pnpm add` 同样在 extensions/ 里跑
   * `pnpm config get registry`,读的是 extensions/ 与用户的 .npmrc、`pnpm_config_registry`,没配时是 npm 官方的。
   * pnpm 失败或没给出地址时抛出它的退出码与输出,下次查询再问。解析结果缓存到 `setRegistry()` 改写
   * extensions/.npmrc 为止;在别处改了配置要重启进程。
   */
  private registry(): Promise<string> {
    if (this.registryUrl) return this.registryUrl;
    const args = ['config', 'get', 'registry'];
    const pending = this.run(args, this.prepareDir()).then(({ code, output }) => {
      const url = code === 0 ? output.split(/\r?\n/).map((line) => line.trim()).reverse().find((line) => /^https?:\/\/\S+$/.test(line)) : undefined;
      if (!url) throw extensionError((t) => t.registryUnreadable(`pnpm ${args.join(' ')}`, code, output.trim().split('\n').slice(-20).join('\n')), 502);
      return url.replace(/\/$/, '');
    });
    pending.catch(() => { if (this.registryUrl === pending) this.registryUrl = null; });
    this.registryUrl = pending;
    return pending;
  }

  /** extensions/.npmrc 里 `registry=` 行的值;没有这一行时 null。 */
  configuredRegistry(): string | null {
    const file = join(this.dir, NPMRC);
    if (!existsSync(file)) return null;
    const values = readTextFile(file).split(/\r?\n/).flatMap((line) => REGISTRY_LINE.exec(line)?.[1].trim() ?? []);
    return values.at(-1) ?? null;
  }

  /**
   * 把 extensions/.npmrc 的 `registry=` 行换成 `url`,其余行原样保留;`url` 为空时删掉这一行,文件只剩空白时删掉文件。
   * 写入后检查更新、搜索、详情和 `pnpm add` 都用新的源。
   */
  setRegistry(url: string): void {
    const value = url.trim();
    if (value && !(/^https?:\/\/\S+$/i.test(value) && URL.canParse(value))) throw extensionError((t) => t.badRegistry(value));
    const file = join(this.prepareDir(), NPMRC);
    const raw = existsSync(file) ? readTextFile(file) : '';
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const lines = raw ? raw.replace(/\r?\n$/, '').split(/\r?\n/) : [];
    const at = lines.findIndex((line) => REGISTRY_LINE.test(line));
    const kept = lines.filter((line) => !REGISTRY_LINE.test(line));
    if (value) kept.splice(at < 0 ? kept.length : at, 0, `registry=${value}`);
    if (kept.some((line) => line.trim())) writeFileSync(file, kept.join(eol) + eol, 'utf8');
    else if (existsSync(file)) unlinkSync(file);
    this.registryUrl = null;
  }

  /**
   * extensions/ 和其中的 package.json 与 pnpm-workspace.yaml,pnpm 以它为工作区根;返回目录。package.json 的
   * `packageManager` 与 Cortico 自己的不同时改成后者:corepack 与 pnpm 都按它选 pnpm 版本,旧版本建的目录随 Cortico 升级换版。
   */
  private prepareDir(): string {
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
    const pkgFile = join(this.dir, 'package.json');
    const existing = existsSync(pkgFile);
    const pkg = existing
      ? readPackageJson(pkgFile) as Record<string, unknown>
      : { name: 'cortico-extensions', private: true, dependencies: {} };
    const packageManager = corticoPackageManager();
    if (!existing || (packageManager && pkg.packageManager !== packageManager)) {
      writeFileSync(pkgFile, JSON.stringify(packageManager ? { ...pkg, packageManager } : pkg, null, 2) + '\n', 'utf8');
    }
    const workspaceFile = join(this.dir, WORKSPACE_FILE);
    if (!existsSync(workspaceFile)) writeFileSync(workspaceFile, '', 'utf8');
    return this.dir;
  }

  /** 已加载扩展的浏览器端产物。服务端据此把页 id 映到 URL 并只发这几个文件。 */
  /** 已装包的图标文件;没装、没声明或文件不合格时 null。 */
  icon(name: string): { file: string; type: string } | null {
    if (!PACKAGE_NAME.test(name) || !readInstalled(this.dir).some((p) => p.name === name)) return null;
    const pkgDir = join(this.dir, 'node_modules', ...name.split('/'));
    const pkg = readPackageJson(join(pkgDir, 'package.json'));
    return pkg ? extensionIconFile(pkgDir, pkg) : null;
  }

  webUiAssets(): readonly ExtensionWebUiAsset[] {
    return this.booted.webUiAssets;
  }

  /** 经上一版契约过渡层加载的扩展的 WebUI 页 id。 */
  previousContractPages(): ReadonlySet<string> {
    return new Set(this.booted.records.flatMap((r) => r.loaded && r.previousContract && r.kind && r.worldId
      ? [pageIdFor(EXTENSION_PAGE_KIND[r.kind], r.worldId)]
      : []));
  }

  /** 将本进程的加载结果与当前安装状态比较；不一致时标记待重启。 */
  list(language: Language = 'zh'): { dir: string; platform: NodeJS.Platform; extensions: ExtensionInfo[] } {
    const onDisk = new Map(readInstalled(this.dir).map((p) => [p.name, p.spec]));
    const packageAt = (name: string) => readPackageJson(join(this.dir, 'node_modules', ...name.split('/'), 'package.json'));
    const out: ExtensionInfo[] = [];
    for (const r of this.booted.records) {
      const spec = onDisk.get(r.name);
      onDisk.delete(r.name);
      if (r.given) {
        const { given: _given, reason, warnings, ...rest } = r;
        out.push({ ...rest, reason: reason?.(language), warnings: warnings?.(language), installedVersion: r.version, state: r.loaded ? 'loaded' : 'failed', builtin: true });
        continue;
      }
      const pkg = spec === undefined ? null : packageAt(r.name);
      const installedVersion = spec === undefined ? undefined : pkg?.version ?? null;
      const state: ExtensionInfo['state'] = spec === undefined ? 'removed'
        : this.uninstalled.has(r.name) || spec !== r.spec || installedVersion !== r.version ? 'pending-restart'
        : r.loaded ? 'loaded' : r.idle ? 'idle' : 'failed';
      const author = pkg ? packageAuthor(pkg) : undefined;
      const pkgDir = join(this.dir, 'node_modules', ...r.name.split('/'));
      // 引用内建实现的记录每次现取:运行中才执行的 import() 也算
      const builtin = pkg ? builtinImportsOf(realpathSync(pkgDir)) : [];
      const warnings = [...r.warnings?.(language) ?? [], ...builtin.map(({ file, specifier }) => text(language).builtinImport(file, specifier))];
      out.push({
        ...r,
        reason: r.reason?.(language),
        warnings: warnings.length ? warnings : undefined,
        ...(pkg ? { metadata: packageMetadata(pkg, language) } : {}),
        ...(author ? { author } : {}),
        ...(pkg && extensionIconFile(pkgDir, pkg) ? { icon: true } : {}),
        ...(spec === undefined ? {} : { installedVersion }),
        state,
      });
    }
    // 本进程没加载的包仅报告 manifest 声明，浏览器产物状态在下一次加载时确定。
    for (const [name, spec] of onDisk) {
      const pkg = packageAt(name);
      const parsed = pkg ? parseExtensionManifest(pkg, language) : null;
      const manifest = parsed?.ok ? parsed.manifest : null;
      out.push({
        name,
        spec,
        version: pkg?.version ?? null,
        installedVersion: pkg?.version ?? null,
        webUiClient: manifest?.webUiClient !== undefined,
        ...(manifest ? { kind: manifest.kind, api: manifest.api } : {}),
        ...(manifest && manifest.webUiClient === undefined ? { webUi: 'none' as const } : {}),
        ...(parsed?.warnings.length ? { warnings: parsed.warnings } : {}),
        loaded: false,
        state: 'pending-restart',
        ...(pkg?.description ? { description: pkg.description } : {}),
        ...(pkg ? { metadata: packageMetadata(pkg, language) } : {}),
        ...(pkg && packageAuthor(pkg) ? { author: packageAuthor(pkg) } : {}),
        ...(pkg && extensionIconFile(join(this.dir, 'node_modules', ...name.split('/')), pkg) ? { icon: true } : {}),
      });
    }
    const all = [...out, ...(this.builtins?.(language) ?? [])];
    return { dir: this.dir, platform: process.platform, extensions: this.decorate ? all.map((item) => this.decorate!(item, language)) : all };
  }

  /**
   * 逐包检查 npm 的 latest，保留单包失败，跳过本机链接。latest 要求更新的框架时,改列本框架装得了的最新正式版;
   * 没有比已装的更新的就不列。
   */
  async updates(language: Language = 'zh'): Promise<ExtensionUpdateResult> {
    const checks = readInstalled(this.dir)
      .filter(({ spec }) => !LOCAL_SPEC.test(spec))
      .map(async ({ name }) => {
        try {
          const installedVersion = readPackageJson(join(this.dir, 'node_modules', ...name.split('/'), 'package.json'))?.version;
          if (!installedVersion) throw extensionError((t) => t.localPackageMissing);
          const info = await this.packageInfo(name, undefined, language);
          const newer = newerVersion(info.version, installedVersion);
          if (newer === null) throw extensionError((t) => t.versionIncomparable(installedVersion, info.version));
          if (!newer) return {};
          if (info.history.find((entry) => entry.version === info.version)?.needsFramework) {
            const usable = info.history
              .filter((entry) => !entry.problems && !entry.version.includes('-') && newerVersion(entry.version, installedVersion))
              .reduce<string | null>((best, { version }) => (best === null || newerVersion(version, best) ? version : best), null);
            return usable ? { update: { name, installedVersion, latestVersion: usable, problems: [] } } : {};
          }
          return { update: { name, installedVersion, latestVersion: info.version, problems: info.problems ?? [] } };
        } catch (err) {
          return { error: { name, error: errorText(err, language) } };
        }
      });
    const results = await Promise.all(checks);
    return {
      updates: results.flatMap((result) => result.update ? [result.update] : []),
      errors: results.flatMap((result) => result.error ? [result.error] : []),
    };
  }

  /**
   * 列出 npm 上带这一类关键字的全部包。**不接文本查询**:registry 的 `text=` 在
   * `keywords:` 过滤之下只影响排序不缩小结果(实测 `keywords:cortico-world 任意词`
   * 仍返回同样 8 条),筛选交给 WebUI 在整份结果上做。
   * `keywords:` 查询一个包都没回时，再按关键字本身做文本搜索(不认 `keywords:` 的 registry 对它回空列表);
   * 两种查询的结果都只留带这个关键字的包。
   */
  private readonly partialSearch = new Map<ExtensionKind, boolean>();
  /** 最近一次这一类的搜索翻到了上限:后面可能还有包没列出来。 */
  searchPartial(kind: ExtensionKind = 'world'): boolean { return this.partialSearch.get(kind) ?? false; }

  /** 搜索与安装用的 registry 地址，见 `registry()`。 */
  npmRegistry(): Promise<string> { return this.registry(); }

  installedNames(): string[] { return readInstalled(this.dir).map((p) => p.name); }

  async search(kind: ExtensionKind = 'world'): Promise<ExtensionSearchHit[]> {
    this.partialSearch.set(kind, false);
    const keyword = EXTENSION_KEYWORDS[kind];
    const installed = new Set(readInstalled(this.dir).map((p) => p.name));
    const hits: ExtensionSearchHit[] = [];
    const seen = new Set<string>();
    const registry = await this.registry();
    /** 按 `query` 翻页收进带关键字的包；返回 registry 回了多少条(过滤前)。 */
    const collect = async (query: string): Promise<number> => {
      let received = 0;
      for (let from = 0; from < SEARCH_MAX_HITS; from += SEARCH_PAGE_SIZE) {
        const text = encodeURIComponent(query);
        const url = `${registry}/-/v1/search?text=${text}&size=${SEARCH_PAGE_SIZE}&from=${from}`;
        const data = (await this.fetchJson(url)) as RegistrySearchResponse;
        const objects = data.objects ?? [];
        received += objects.length;
        for (const obj of objects) {
          const p = obj.package;
          if (!p?.name || !p.version || !(p.keywords ?? []).includes(keyword)) continue;
          if (seen.has(p.name)) continue;
          seen.add(p.name);
          const repository = p.links?.repository;
          hits.push({
            name: p.name,
            version: p.version,
            description: p.description ?? '',
            kind,
            ...(p.date ? { date: p.date } : {}),
            ...(p.publisher?.username ? { publisher: p.publisher.username } : {}),
            ...(p.maintainers?.length ? { maintainers: p.maintainers.flatMap((m) => m.username ? [m.username] : []) } : {}),
            ...(p.license ? { license: p.license } : {}),
            ...(p.keywords?.length ? { keywords: p.keywords } : {}),
            downloads: {},
            dependents: Number(obj.dependents) || 0,
            links: {
              ...(p.links?.npm ? { npm: p.links.npm } : {}),
              ...(repository ? { repository: repositoryWebUrl(repository) } : {}),
              ...(p.links?.homepage ? { homepage: p.links.homepage } : {}),
            },
            installed: installed.has(p.name),
          });
        }
        if (objects.length < SEARCH_PAGE_SIZE) break;
        if (from + SEARCH_PAGE_SIZE >= SEARCH_MAX_HITS) this.partialSearch.set(kind, true);
      }
      return received;
    };
    if (await collect(`keywords:${keyword}`) === 0) await collect(keyword);
    const stats = await this.downloadStats(hits.map((hit) => hit.name));
    for (const hit of hits) Object.assign(hit.downloads, stats.get(hit.name));
    return hits;
  }

  /**
   * 向 npm 下载统计问每个包的近 7 天、近 30 天与累计下载量,都按截至 UTC 昨天的日期区间问。
   * 不带 scope 的合批问,带 scope 的逐个问。
   * 累计按 365 天一段往前加,一个包某段为 0 就不再往前问;中间有整年无下载的包因此少计更早的下载。
   * 某次请求失败,涉及的包就缺那一项;统计接口整个不可达时返回空表,列表照常出。
   */
  private async downloadStats(names: string[]): Promise<Map<string, Partial<ExtensionSearchHit['downloads']>>> {
    const point = async (period: string, batch: string[]): Promise<Map<string, number>> => {
      const plain = batch.filter((name) => !name.startsWith('@'));
      const groups = [
        ...Array.from({ length: Math.ceil(plain.length / DOWNLOADS_BULK_MAX) }, (_, i) => plain.slice(i * DOWNLOADS_BULK_MAX, (i + 1) * DOWNLOADS_BULK_MAX)),
        ...batch.filter((name) => name.startsWith('@')).map((name) => [name]),
      ];
      const counts = new Map<string, number>();
      await Promise.all(groups.map(async (group) => {
        let data: unknown;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), DOWNLOADS_TIMEOUT_MS); });
        try { data = await Promise.race([this.fetchJson(`${DOWNLOADS_API}/${period}/${group.join(',')}`), late]); } catch { return; } finally { clearTimeout(timer); }
        // 只问一个包时回的是那个包本身,问多个时按包名分开回,没有数据的包是 null
        const entries = group.length === 1 ? { [group[0]!]: data } : (data ?? {}) as Record<string, unknown>;
        for (const name of group) {
          const n = (entries[name] as { downloads?: unknown } | null | undefined)?.downloads;
          if (typeof n === 'number') counts.set(name, n);
        }
      }));
      return counts;
    };
    const day = (date: Date) => date.toISOString().slice(0, 10);
    const yesterday = Date.now() - 86_400_000;
    const last = (days: number) => `${day(new Date(yesterday - (days - 1) * 86_400_000))}:${day(new Date(yesterday))}`;
    const [week, month, total] = await Promise.all([point(last(7), names), point(last(30), names), (async () => {
      const sums = new Map<string, number>();
      let pending = names;
      for (let end = new Date(yesterday); pending.length && day(end) >= DOWNLOADS_EPOCH;) {
        const start = new Date(end.getTime() - (DOWNLOADS_WINDOW_DAYS - 1) * 86_400_000);
        const from = day(start) < DOWNLOADS_EPOCH ? DOWNLOADS_EPOCH : day(start);
        const counts = await point(`${from}:${day(end)}`, pending);
        // 有一段没问到,这个包的累计就不完整,整项不报
        for (const name of pending) {
          const n = counts.get(name);
          if (n === undefined) sums.delete(name); else sums.set(name, (sums.get(name) ?? 0) + n);
        }
        pending = pending.filter((name) => (counts.get(name) ?? 0) > 0);
        end = new Date(start.getTime() - 86_400_000);
      }
      return sums;
    })()]);
    return new Map(names.map((name) => [name, {
      ...(week.has(name) ? { week: week.get(name) } : {}),
      ...(month.has(name) ? { month: month.get(name) } : {}),
      ...(total.has(name) ? { total: total.get(name) } : {}),
    }]));
  }

  /**
   * 一个包的详情。WebUI 在操作员点开某张卡片时才调，因此这里取整份包文档
   * (`GET /<name>`，比搜索结果多出 cortico 声明、许可证、体积与版本史)。
   * readme 不回传：一份 30KB 以上的 markdown，WebUI 也不渲染它。
   */
  async packageInfo(name: string, version?: string, language: Language = 'zh'): Promise<ExtensionPackageDetail> {
    if (!PACKAGE_NAME.test(name)) throw extensionError((t) => t.badPackageName(name));
    const doc = (await this.fetchJson(`${await this.registry()}/${name.replace('/', '%2F')}`)) as RegistryPackument;
    // staged publishing 的占位版本不是作者发的,装上也用不了:版本史、版本数与按版本号取都不认它
    for (const [v, manifest] of Object.entries(doc.versions ?? {})) if (manifest.stub !== undefined) delete doc.versions![v];
    const latest = version ? doc['dist-tags']?.[version] ?? version : doc['dist-tags']?.latest;
    const v = latest ? doc.versions?.[latest] : undefined;
    if (!latest || !v) throw extensionError((t) => t.registryNoVersion(name, version ?? 'latest'), 502);

    const parsed = parseExtensionManifest(v, language);
    const displayName = parsed.ok ? parsed.manifest.locales?.[authorLanguage(language)]?.displayName ?? parsed.manifest.displayName : undefined;
    const times = Object.keys(doc.versions ?? {}).map((version) => [version, doc.time?.[version] ?? ''] as const);
    const history = times
      .sort((a, b) => (a[1] < b[1] ? 1 : -1))
      .map(([version, date]) => {
        // 包文档的 versions 里每个版本都带完整 manifest
        const manifest = parseExtensionManifest(doc.versions![version], language);
        return {
          version, date,
          ...(manifest.ok ? {} : { problems: manifest.reasons, ...(manifest.needsFramework ? { needsFramework: manifest.needsFramework } : {}) }),
          ...(manifest.ok && manifest.warnings.length ? { warnings: manifest.warnings } : {}),
        };
      });
    const spec = readInstalled(this.dir).find((p) => p.name === name)?.spec;
    const repository = urlOf(v.repository);
    const bugs = urlOf(v.bugs);
    const author = packageAuthor(v);

    return {
      name,
      version: latest,
      ...(displayName ? { displayName } : {}),
      ...(v.description ? { description: v.description } : {}),
      ...(v.license ? { license: v.license } : {}),
      ...(v.keywords?.length ? { keywords: v.keywords } : {}),
      ...(doc.time?.[latest] ? { published: doc.time[latest] } : {}),
      ...(doc.time?.created ? { created: doc.time.created } : {}),
      versionCount: times.length,
      history,
      ...(v.deprecated ? { deprecated: v.deprecated } : {}),
      ...(parsed.ok
        ? { manifest: parsed.manifest, frameworkApi: EXTENSION_API_VERSIONS[parsed.manifest.kind] }
        : { problems: parsed.reasons }),
      warnings: parsed.warnings,
      ...(v.engines?.node ? { engines: v.engines.node } : {}),
      ...(v.os?.length ? { os: v.os } : {}),
      ...(v.dist?.unpackedSize ? { unpackedSize: v.dist.unpackedSize } : {}),
      ...(v.dist?.fileCount ? { fileCount: v.dist.fileCount } : {}),
      dependencies: Object.keys(v.dependencies ?? {}),
      maintainers: (v.maintainers ?? []).map((m) => m.username ?? m.name ?? '').filter(Boolean),
      ...(author ? { author } : {}),
      ...(v._npmUser?.name ? { publisher: v._npmUser.name } : {}),
      links: {
        npm: `https://www.npmjs.com/package/${name}`,
        ...(repository ? { repository: repositoryWebUrl(repository) } : {}),
        ...(v.homepage ? { homepage: v.homepage } : {}),
        ...(bugs ? { bugs } : {}),
      },
      installed: spec !== undefined,
      ...(spec !== undefined ? { installedSpec: spec } : {}),
    };
  }

  /**
   * 装之前看一眼声明:本机目录读 package.json,npm 包读包文档。只解析 manifest,不导入包代码;
   * `expectedKind` 给了就要求类别一致。`linked`:本体经 Cortico Link 跑,可以装在 Core 以外的机器上;`os`:包写了只能在哪些系统上跑。
   */
  async check(target: ExtensionInstallTarget, expectedKind?: ExtensionKind, language: Language = 'zh'): Promise<{ name: string; version: string; kind: ExtensionKind; linked: boolean; os?: string[] }> {
    const spec = this.installSpec(target);
    if ('path' in target) {
      const pkg = readPackageJson(join(spec, 'package.json'));
      const parsed = pkg ? parseExtensionManifest(pkg, language) : null;
      if (!pkg || !parsed) throw extensionError((t) => t.noPackageJson(spec));
      if (!parsed.ok) throw new Error(parsed.reasons.join('\n'));
      if (!pkg.name || !PACKAGE_NAME.test(pkg.name) || !pkg.version) throw extensionError((t) => t.noNameOrVersion);
      const { kind } = parsed.manifest;
      if (expectedKind && kind !== expectedKind) throw extensionError((t) => t.kindMismatch(kind));
      return { name: pkg.name, version: pkg.version, kind, linked: runsLinked(parsed.manifest) };
    }
    const info = await this.packageInfo(target.name.trim(), target.version?.trim() || undefined, language);
    if (info.problems?.length) throw new Error(info.problems.join('\n'));
    if (!info.manifest) throw extensionError((t) => t.manifestUnusable);
    const { kind } = info.manifest;
    if (expectedKind && kind !== expectedKind) throw extensionError((t) => t.kindMismatch(kind));
    return { name: info.name, version: info.version, kind, linked: runsLinked(info.manifest), ...(info.os ? { os: info.os } : {}) };
  }

  /**
   * `pnpm add` 之后,构建脚本被跳过的包里是某个已装扩展直接依赖的,在 `allowBuilds` 里改成 true 并 `pnpm rebuild`:
   * 装扩展就是信任它和它列出的依赖。其余的仍不构建,在 `allowBuilds` 里写成待定值,回执列出包名与批准的命令。
   * 这次新进 dependencies 的包随后经 `loadAdded()` 加载,经 Link 跑的包换版本经 `updateLinked()` 换上;
   * `restartRequired` 为 false 表示现在跑的就是它。
   */
  async install(target: ExtensionInstallTarget, language: Language = 'zh'): Promise<ExtensionInstallResult> {
    const spec = this.installSpec(target);
    if (this.linkedOnly && !(await this.check(target, 'world', language)).linked) throw extensionError((t) => t.needsLink);
    return this.exclusive(async () => {
      this.prepareDir();
      const before = new Map(readInstalled(this.dir).map((p) => [p.name, p.spec]));
      const output = [await this.pnpm(['add', spec, LENIENT_BUILDS])];
      const skipped = pendingBuilds(this.dir);
      const direct = new Set(readInstalled(this.dir).flatMap(({ name }) =>
        Object.keys(readPackageJson(join(this.dir, 'node_modules', ...name.split('/'), 'package.json'))?.dependencies ?? {})));
      const approve = skipped.filter((name) => direct.has(name));
      const pending = skipped.filter((name) => !direct.has(name));
      setAllowBuilds(this.dir, approve, 'true');
      setAllowBuilds(this.dir, pending, UNDECIDED_BUILD);
      if (approve.length) output.push(await this.pnpm(['rebuild', ...approve]));
      if (pending.length) output.push(text(language).buildsPending(pending.join(' '), this.dir));
      const installed = readInstalled(this.dir);
      const added = installed.find((p) => !before.has(p.name));
      const updated = added ? undefined : installed.find((p) => this.isTarget(p, target, before.get(p.name)));
      const record = added ? await this.loadAdded(added, language) : updated ? await this.updateLinked(updated, language) : null;
      const t = text(language);
      const receipt = !record ? t.installed(spec)
        : record.loaded ? t.installedLoaded(spec, record.worldId!)
        : t.installedNotLoaded(spec, record.reason!(language));
      return { output: [receipt, ...output].join('\n'), restartRequired: !record?.loaded };
    });
  }

  /**
   * 加载启动后装上的包,返回它的记录;要等重启的包返回 null,不 import。在本进程加载的只有没加载过的 World 包:
   * 包名在本进程没有记录(启动时在磁盘上的包、卸载过的包、此前追加的包都有),且包目录的真实路径没被 import 过。
   * 检查与启动时相同,被拒的包记为加载失败。
   */
  private async loadAdded(installed: { name: string; spec: string }, language: Language): Promise<ExtensionRecord | null> {
    const { addWorld, booted } = this;
    if (!addWorld || booted.records.some((record) => record.name === installed.name)) return null;
    const pkgDir = join(this.dir, 'node_modules', ...installed.name.split('/'));
    const pkg = readPackageJson(join(pkgDir, 'package.json'));
    if (!pkg) return null;
    const parsed = parseExtensionManifest(pkg);
    if (parsed.ok && (parsed.manifest.kind !== 'world' || importedPackageDirs.has(realpathSync(pkgDir)))) return null;
    registerFrameworkResolver();
    const load = await loadPackage(this.dir, installed, {
      taken: { world: new Set(this.takenWorldIds?.() ?? []), provider: new Set() }, linkedOnly: this.linkedOnly,
    });
    booted.records.push(load.record);
    if (load.world) {
      booted.worlds.push(load.world);
      if (load.linked) booted.linked.set(load.world.id, load.linked);
      if (load.webUiAsset) booted.webUiAssets.push(load.webUiAsset);
      booted.worldOwners[load.world.id] = installed.name;
      writeWorldOwners(join(this.dir, WORLD_OWNERS_FILE), booted.worldOwners);
      await addWorld(load.world, language);
    }
    return load.record;
  }

  /** `pnpm add` 重装的是不是这一项;本机路径的包按路径或变了的 spec 认。 */
  private isTarget({ name, spec }: { name: string; spec: string }, target: ExtensionInstallTarget, before: string | undefined): boolean {
    if (!('path' in target)) return name === target.name.trim();
    return spec !== before || readPackageJson(join(this.installSpec(target), 'package.json'))?.name === name;
  }

  /** 换上经 Link 跑的包的新版本,返回它的记录;要等重启的返回 null。 */
  private async updateLinked(installed: { name: string; spec: string }, language: Language): Promise<ExtensionRecord | null> {
    const { booted, replaceWorld } = this;
    const at = booted.records.findIndex((record) => record.name === installed.name);
    const old = booted.records[at];
    if (!replaceWorld || !old?.linked || !old.loaded) return null;
    const pkgDir = join(this.dir, 'node_modules', ...installed.name.split('/'));
    const parsed = parseExtensionManifest(readPackageJson(join(pkgDir, 'package.json')) ?? {});
    if (!parsed.ok || !runsLinked(parsed.manifest)) return null;
    const id = old.worldId!;
    const others = [...this.takenWorldIds?.() ?? []].filter((taken) => taken !== id);
    const load = await loadPackage(this.dir, installed, { taken: { world: new Set(others), provider: new Set() }, linkedOnly: this.linkedOnly });
    if (!load.world || load.world.id !== id) return null;
    booted.records[at] = load.record;
    booted.linked.set(id, load.linked!);
    this.setAsset(id, load.webUiAsset);
    await replaceWorld(load.world, language);
    return load.record;
  }

  /** 一个 World 包的面板产物:换成这份,没有就拿掉。 */
  private setAsset(worldId: string, asset: ExtensionWebUiAsset | undefined): void {
    const { webUiAssets } = this.booted;
    const at = webUiAssets.findIndex((entry) => entry.pageId === pageIdFor('world', worldId));
    if (at >= 0) webUiAssets.splice(at, 1);
    if (asset) webUiAssets.push(asset);
  }

  async uninstall(name: string, language: Language = 'zh'): Promise<string> {
    if (!PACKAGE_NAME.test(name)) throw extensionError((t) => t.badPackageName(name));
    return this.exclusive(async () => {
      this.prepareDir();
      const item = this.list(language).extensions.find((entry) => entry.name === name && !entry.builtin && entry.state !== 'removed');
      if (!item) throw extensionError((t) => t.notInstalled(name));
      if (item.enabled) throw inUse(item.kind);
      const remove = () => {
        const current = this.decorate?.(item, language) ?? item;
        if (current.enabled) throw inUse(item.kind);
        return this.pnpm(['remove', name, LENIENT_BUILDS]);
      };
      const ids = Object.entries(this.booted.worldOwners).filter(([, owner]) => owner === name).map(([id]) => id);
      // 本进程卸过又装回的供应商,模块在第一次卸载时已撤下。
      const providerId = item.loaded && item.kind === 'provider' && !this.uninstalled.has(name) ? item.worldId : undefined;
      const output = await (providerId && this.removeProvider
        ? this.removeProvider(providerId, remove)
        : ids.reduceRight<() => Promise<string>>((next, id) =>
          this.removeWorld ? () => this.removeWorld!(id, next) : next, remove)());
      const record = this.booted.records.find((entry) => entry.name === name);
      if (record?.linked) this.forgetLinked(record);
      else this.uninstalled.add(name);
      return `${text(language).uninstalled(name)}\n${output}`;
    });
  }

  /** 经 Link 跑的包卸载后本进程里什么都不留,重装时照新装的加载。 */
  private forgetLinked(record: ExtensionRecord): void {
    const { booted } = this;
    booted.records.splice(booted.records.indexOf(record), 1);
    if (!record.loaded) return;
    const id = record.worldId!;
    booted.linked.delete(id);
    booted.worlds.splice(booted.worlds.findIndex((world) => world.id === id), 1);
    this.setAsset(id, undefined);
    delete booted.worldOwners[id];
    writeWorldOwners(join(this.dir, WORLD_OWNERS_FILE), booted.worldOwners);
  }

  private installSpec(target: ExtensionInstallTarget): string {
    if ('path' in target) {
      const raw = target.path.trim();
      if (!LOCAL_PATH.test(raw)) throw extensionError((t) => t.badPathChars);
      const abs = isAbsolute(raw) ? raw : resolve(this.repoRoot, raw);
      if (!existsSync(abs) || !statSync(abs).isDirectory()) throw extensionError((t) => t.dirMissing(abs));
      if (!existsSync(join(abs, 'package.json'))) throw extensionError((t) => t.noPackageJson(abs));
      return abs;
    }
    const name = target.name.trim();
    if (!PACKAGE_NAME.test(name)) throw extensionError((t) => t.badPackageName(name));
    const version = target.version?.trim() ?? '';
    if (version && !VERSION_SPEC.test(version)) throw extensionError((t) => t.badVersion(version));
    return version ? `${name}@${version}` : name;
  }

  /** Stops admitting mutations and waits for the complete active transaction, including rollback. */
  async close(): Promise<void> {
    this.closing = true;
    await this.active?.catch(() => {});
  }

  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.closing) throw extensionError((t) => t.shuttingDown, 503);
    if (this.active) throw extensionError((t) => t.busy, 409);
    const active = Promise.resolve().then(work);
    this.active = active;
    try { return await active; }
    finally { this.active = null; }
  }

  /** 在 extensions/ 里跑 pnpm,回输出的末 20 行;非零退出时抛出。 */
  private async pnpm(args: string[]): Promise<string> {
    const { code, output } = await this.run(args, this.dir);
    const tail = output.trim().split('\n').slice(-20).join('\n');
    if (code !== 0) throw extensionError((t) => t.pnpmFailed(args[0], code, tail));
    return tail;
  }
}
