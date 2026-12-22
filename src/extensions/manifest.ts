/**
 * 解析 package.json 的 cortico 扩展声明，不访问文件系统；装载器与 check:extension 共用。
 * kind 必须为 world、provider 或 bot；api 必须等于这一类的契约版本,或是上一版契约(给 warning,由
 * previous-contract.ts 过渡)。
 * webUiClient 和 webUiStyle 是预构建产物的包内相对路径；服务端分配 URL。
 * 包必须使用 type=module，使扩展与框架通过同一 ESM 解析方式共享模块实例。
 * engines.cortico 写最低框架版本(`>=x.y.z`),本框架更旧时解析不通过。
 * 扩展市场读的 tags、locales、screenshots 这里只校验形状,不合格给 warning;合格的 locales 还给本机包的显示名用。
 */

import type { Language } from '../core/language.ts';
import { text } from './strings.ts';
import { isPreviousContract, renamePreviousManifestFields, UPGRADING_URL } from './previous-contract.ts';
import { frameworkVersion, isOlderFramework, minimumFramework } from '../framework-version.ts';

export type ExtensionKind = 'world' | 'provider' | 'bot';
export const EXTENSION_KINDS: readonly ExtensionKind[] = ['world', 'provider', 'bot'];

/**
 * 三类扩展各自的契约版本。一类的接口不兼容变更只递增这一类:
 * world 看 `WorldDefinition`,provider 看 `ProviderModule`,bot 看 `BotDefinition`
 * (连同 `BotParts`、`Persona`、`LoadedConfig`);`WebUiPanelContext` 与其余共用接口
 * 变更时三类一起加一。同一次发布里的多处变更合计加一。
 */
export const EXTENSION_API_VERSIONS: Readonly<Record<ExtensionKind, number>> = {
  world: 6,
  provider: 6,
  bot: 7,
};

/** npm 上按类发现用的关键字。 */
export const EXTENSION_KEYWORDS: Readonly<Record<ExtensionKind, string>> = {
  world: 'cortico-world',
  provider: 'cortico-provider',
  bot: 'cortico-bot',
};

/** 框架导入前缀 cortico/ 对应 src/ 下的路径，由 runtime.ts 的模块钩子解析。 */
export const FRAMEWORK_SPECIFIER = 'cortico';

/** `cortico.icon` 接受的图片格式,按扩展名给出响应的 Content-Type。 */
export const ICON_TYPES: Readonly<Record<string, string>> = { '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

export interface ExtensionManifest {
  /** WebUI 卡片与详情的标题;缺席时用包名。读它不需要导入包代码。 */
  displayName?: string;
  /** 作者写的中英两份显示名与简介,按 `authorLanguage` 取。 */
  locales?: ExtensionLocales;
  /** 包内相对路径,`.png` / `.webp` / `.svg`;WebUI 卡片的头像。bot 包的 png 图标还是新建部署的初始头像。 */
  icon?: string;
  kind: ExtensionKind;
  api: number;
  /** 包内相对路径,`.js` / `.mjs`。 */
  webUiClient?: string;
  /** 包内相对路径,`.css`。要有 `webUiClient` 才有意义。 */
  webUiStyle?: string;
  /** 包内相对路径,`.json`;`pnpm describe:extension` 生成的自描述文件。 */
  describe?: string;
  /** World 支持的 Cortico Link 版本,如 `1.0`:本体跑在 Core 进程之外,可以在另一台设备上。 */
  link?: string;
  /** 经 Link 运行时本体从 `ctx.secret` 读的密钥名。 */
  secrets?: readonly string[];
}

/** package.json 里我们会看的字段。 */
export interface ExtensionPackageJson {
  name?: string;
  version?: string;
  description?: string;
  author?: string | { name?: string };
  license?: string;
  homepage?: string;
  repository?: string | { url?: string };
  bugs?: string | { url?: string };
  engines?: Record<string, string>;
  type?: string;
  main?: string;
  module?: string;
  exports?: unknown;
  keywords?: string[];
  dependencies?: Record<string, string>;
  cortico?: unknown;
}

export type ExtensionManifestResult =
  | { ok: true; manifest: ExtensionManifest; warnings: string[] }
  | {
      ok: false; reasons: string[]; warnings: string[];
      /** 本框架比 engines.cortico 要求的旧时,要求的版本。 */
      needsFramework?: string;
    };

/** 包内相对路径仅使用 /；拒绝绝对路径、盘符、.. 段和开头的分隔符。 */
export function isSafeRelativeFile(p: unknown): p is string {
  if (typeof p !== 'string' || p === '') return false;
  if (p.includes('\\') || p.startsWith('/') || /^[A-Za-z]:/.test(p)) return false;
  return !p.split('/').some((seg) => seg === '..' || seg === '');
}

export type ExtensionLocales = Partial<Record<'zh' | 'en', { displayName?: string; description?: string }>>;

/** 作者写的文字(`locales`、自描述)只有 zh 与 en 两份:zh 读 zh,zh-Hant 与其余语言读 en。 */
export const authorLanguage = (language: Language): 'zh' | 'en' => language === 'zh' ? 'zh' : 'en';

const isStringArray = (v: unknown): boolean => Array.isArray(v) && v.every((item) => typeof item === 'string');

/** `{ zh?, en? }`,每项是只含字符串 displayName / description 的对象。 */
function isLocales(v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return Object.entries(v).every(([language, entry]) =>
    (language === 'zh' || language === 'en')
    && !!entry && typeof entry === 'object' && !Array.isArray(entry)
    && Object.entries(entry).every(([key, value]) => (key === 'displayName' || key === 'description') && typeof value === 'string'));
}

/** reasons 与 warnings 按 `language` 给。`framework` 是本框架的版本,为 null 时不核对 engines.cortico。 */
export function parseExtensionManifest(
  pkg: ExtensionPackageJson, language: Language = 'zh', framework: string | null = frameworkVersion(),
): ExtensionManifestResult {
  const t = text(language);
  const reasons: string[] = [];
  const warnings: string[] = [];

  if (pkg.type !== 'module') {
    reasons.push(t.typeModule);
  }

  const block = pkg.cortico;
  if (!block || typeof block !== 'object' || Array.isArray(block)) {
    reasons.push(t.corticoMissing);
    return { ok: false, reasons, warnings };
  }
  let m = block as Record<string, unknown>;
  const displayName = typeof m.displayName === 'string' ? m.displayName.trim() : '';
  if (m.displayName !== undefined && !displayName) warnings.push(t.displayNameEmpty);
  const icon = isSafeRelativeFile(m.icon) && Object.keys(ICON_TYPES).some((ext) => (m.icon as string).toLowerCase().endsWith(ext)) ? m.icon : undefined;
  if (m.icon !== undefined && icon === undefined) {
    warnings.push(t.iconBad(Object.keys(ICON_TYPES).join(' / '), JSON.stringify(m.icon)));
  }

  const kind = m.kind;
  const kindOk = typeof kind === 'string' && (EXTENSION_KINDS as readonly string[]).includes(kind);
  if (!kindOk) {
    reasons.push(t.kindBad(EXTENSION_KINDS.map((k) => `"${k}"`), JSON.stringify(kind)));
  }

  const range = pkg.engines?.[FRAMEWORK_SPECIFIER];
  const minimum = minimumFramework(range);
  if (range !== undefined && minimum === null) warnings.push(t.frameworkRangeBad(JSON.stringify(range)));
  const needsFramework = minimum !== null && framework !== null && isOlderFramework(framework, minimum) ? minimum : undefined;
  if (needsFramework) reasons.push(t.frameworkTooOld(needsFramework, framework!));

  const api = m.api;
  // kind 认不出时不比版本:每一类的契约版本各走各的,不知道是哪一类就没有可比的数。
  const expected = kindOk ? EXTENSION_API_VERSIONS[kind as ExtensionKind] : undefined;
  if (typeof api !== 'number' || !Number.isInteger(api) || api < 1) {
    reasons.push(expected === undefined ? t.apiNotInteger(JSON.stringify(api)) : t.apiNotInteger(JSON.stringify(api), kind as string, expected));
  } else if (expected !== undefined && isPreviousContract(kind as string, api)) {
    warnings.push(t.previousContract(kind as string, api, expected, UPGRADING_URL));
    m = renamePreviousManifestFields(m);
  } else if (expected !== undefined && api < expected) {
    reasons.push(t.apiTooOld(kind as string, api, expected));
  } else if (expected !== undefined && api > expected) {
    reasons.push(t.apiTooNew(kind as string, api, expected));
  }

  const client = m.webUiClient;
  if (client !== undefined) {
    if (!isSafeRelativeFile(client)) {
      reasons.push(t.clientPath(JSON.stringify(client)));
    } else if (!/\.m?js$/.test(client)) {
      reasons.push(t.clientNotJs);
    }
  }
  const style = m.webUiStyle;
  if (style !== undefined) {
    if (client === undefined) {
      reasons.push(t.styleWithoutClient);
    } else if (!isSafeRelativeFile(style)) {
      reasons.push(t.stylePath(JSON.stringify(style)));
    } else if (!/\.css$/.test(style)) {
      reasons.push(t.styleNotCss);
    }
  }

  const describe = isSafeRelativeFile(m.describe) && m.describe.endsWith('.json') ? m.describe : undefined;
  if (m.describe !== undefined && describe === undefined) warnings.push(t.describeBad(JSON.stringify(m.describe)));
  if (m.tags !== undefined && !isStringArray(m.tags)) warnings.push(t.tagsBad(JSON.stringify(m.tags)));
  if (m.locales !== undefined && !isLocales(m.locales)) warnings.push(t.localesBad(JSON.stringify(m.locales)));
  if (m.screenshots !== undefined && !isStringArray(m.screenshots)) warnings.push(t.screenshotsBad(JSON.stringify(m.screenshots)));

  const link = kind === 'world' && typeof m.link === 'string' && /^\d+\.\d+$/.test(m.link) ? m.link : undefined;
  if (m.link !== undefined && link === undefined) warnings.push(t.linkBad(JSON.stringify(m.link)));
  const secrets = isStringArray(m.secrets) ? m.secrets as string[] : undefined;
  if (m.secrets !== undefined && !secrets) warnings.push(t.secretsBad(JSON.stringify(m.secrets)));

  if (kindOk) {
    const keyword = EXTENSION_KEYWORDS[kind as ExtensionKind];
    if (!(pkg.keywords ?? []).includes(keyword)) {
      warnings.push(t.keywordMissing(keyword));
    }
  }

  if (reasons.length) return { ok: false, reasons, warnings, ...(needsFramework ? { needsFramework } : {}) };
  return {
    ok: true,
    warnings,
    manifest: {
      ...(displayName ? { displayName } : {}),
      ...(m.locales !== undefined && isLocales(m.locales) ? { locales: m.locales as ExtensionLocales } : {}),
      ...(icon ? { icon } : {}),
      kind: kind as ExtensionKind,
      api: api as number,
      ...(typeof client === 'string' ? { webUiClient: client } : {}),
      ...(typeof style === 'string' ? { webUiStyle: style } : {}),
      ...(describe ? { describe } : {}),
      ...(link ? { link } : {}),
      ...(secrets ? { secrets } : {}),
    },
  };
}

// 浏览器端产物:服务端分配 URL

/**
 * pageId 是 WebUI 产物键，格式为 world:<id>、llm:<id> 或 persona:<id>。
 * 版本写入 URL，使新版本使用新的 ESM 模块地址。URL 的文件名取 jsFile、cssFile 的 basename;
 * 服务端发的是加载扩展时读进内存的 jsBytes、cssBytes,进程重启前与已加载的版本一致。
 */
export interface ExtensionWebUiAsset {
  pageId: string;
  packageName: string;
  version: string;
  jsFile: string;
  jsBytes: Buffer;
  cssFile?: string;
  /** 与 cssFile 同时出现。 */
  cssBytes?: Buffer;
}

/** 进 URL 的一段:只留 `isSafeAssetUrl` 放行的字符,其余(`@` `/` `+` `~`…)换成 `-` / `__`。 */
export function extensionAssetSegment(raw: string): string {
  return raw.replace(/^@/, '').replace(/\//g, '__').replace(/[^A-Za-z0-9._-]/g, '-');
}

export const EXTENSION_ASSET_PREFIX = '/assets/extensions/';

/** `/assets/extensions/<包>/<版本>/<文件名>`。 */
export function extensionAssetUrl(packageName: string, version: string, fileName: string): string {
  return `${EXTENSION_ASSET_PREFIX}${extensionAssetSegment(packageName)}/${extensionAssetSegment(version)}/${extensionAssetSegment(fileName)}`;
}
