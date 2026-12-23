/** 把一个 World 的定义和实例里的静态内容整理成 `LinkDeclaration`。不引用 Node 的模块。 */
import { LANGUAGES, type Language } from '../core/language.ts';
import type { ToolDef, World, WorldWebUiDecl } from '../core/types.ts';
import type { WorldDefinition, WorldSection } from '../world.ts';
import {
  contentHash, type LinkDeclaration, type LinkHook, type LinkPackage, type LinkTool, type LinkWebUi, type PerLanguage,
} from './protocol.ts';

/** 面板的浏览器产物与图标。 */
export interface BodyAssets {
  client?: Uint8Array;
  style?: Uint8Array;
  icon?: { bytes: Uint8Array; mime: string };
}

export interface DeclareOptions {
  package: LinkPackage;
  /** 读 `promptDocs[].path` 指的文件;网页里的本体按打包进来的内容回答。 */
  readFile(path: string): string;
  secrets?: readonly string[];
  assets?: BodyAssets;
}

export function linkTools(tools: readonly ToolDef[]): LinkTool[] {
  return tools.map(({ handler: _handler, ...decl }) => decl);
}

function staticWebUi(decl: WorldWebUiDecl, readFile: (path: string) => string): LinkWebUi {
  return {
    ...(decl.label !== undefined ? { label: decl.label } : {}),
    ...(decl.panels ? { panels: decl.panels } : {}),
    ...(decl.promptDocs ? {
      promptDocs: decl.promptDocs.map(({ path, deploymentPath: _deploymentPath, ...doc }) => ({ ...doc, content: readFile(path) })),
    } : {}),
    ...(decl.storage ? { storage: decl.storage.map(({ stat: _stat, clear: _clear, ...part }) => part) } : {}),
    ...(decl.config ? { config: decl.config } : {}),
    ...(decl.invoke ? { invoke: true } : {}),
    ...(decl.stream ? { stream: true } : {}),
  };
}

/** 没有自己那一份的语言读哪一份:繁体中文读 `zh`,其余读 `en`。 */
export function fallbackLanguage(language: Language): 'zh' | 'en' {
  return language === 'zh' || language === 'zh-Hant' ? 'zh' : 'en';
}

function perLanguage(world: World, readFile: (path: string) => string): PerLanguage<LinkWebUi> {
  const of = (language: Language): LinkWebUi => staticWebUi(world.webUi?.(language) ?? {}, readFile);
  const out: PerLanguage<LinkWebUi> = { zh: of('zh'), en: of('en') };
  for (const language of LANGUAGES) {
    if (language === 'zh' || language === 'en') continue;
    const own = of(language);
    if (JSON.stringify(own) !== JSON.stringify(out[fallbackLanguage(language)])) out[language] = own;
  }
  return out;
}

export function declarationOf(definition: WorldDefinition<WorldSection>, world: World, options: DeclareOptions): LinkDeclaration {
  const hooks: LinkHook[] = [
    ...(world.onTurnEnded ? ['turn-ended' as const] : []),
    ...(world.onHandoffEnded ? ['handoff-ended' as const] : []),
    ...(world.onEventsSettled ? ['settled' as const] : []),
    ...(world.onRunPhase ? ['phase' as const] : []),
    ...(world.outputTap ? ['output' as const] : []),
    ...(world.shutdownVerification ? ['checks' as const] : []),
    ...(definition.configOptions ? ['options' as const] : []),
  ];
  const { client, style, icon } = options.assets ?? {};
  const asset = (bytes: Uint8Array) => ({ hash: contentHash(bytes), size: bytes.byteLength });
  return {
    id: definition.id,
    label: definition.label,
    package: options.package,
    defaults: definition.defaults() as unknown as LinkDeclaration['defaults'],
    tools: linkTools(world.tools()),
    ...(definition.describe ? { describe: definition.describe } : {}),
    hooks,
    secrets: [...options.secrets ?? []],
    webUi: perLanguage(world, options.readFile),
    assets: {
      ...(client ? { client: asset(client) } : {}),
      ...(style ? { style: asset(style) } : {}),
      ...(icon ? { icon: { ...asset(icon.bytes), mime: icon.mime } } : {}),
    },
  };
}
