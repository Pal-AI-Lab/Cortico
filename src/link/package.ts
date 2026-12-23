/** 从装好的包目录里读出本体要的东西:入口、包信息、面板产物、图标与密钥名。 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extensionIconFile, extensionPackageFile, resolveExtensionEntry } from '../extensions.ts';
import { parseExtensionManifest, type ExtensionPackageJson } from '../extensions/manifest.ts';
import { readTextFile } from '../core/util.ts';
import type { BodyAssets } from './declare.ts';
import type { LinkPackage } from './protocol.ts';

export interface LinkPackageFiles {
  entry: string;
  package: LinkPackage;
  secrets: readonly string[];
  assets: BodyAssets;
}

export function readLinkPackage(pkgDir: string): LinkPackageFiles {
  const pkg = JSON.parse(readTextFile(join(pkgDir, 'package.json'))) as ExtensionPackageJson & { os?: string[] };
  const parsed = parseExtensionManifest(pkg);
  if (!parsed.ok) throw new Error(`${pkg.name ?? pkgDir}: ${parsed.reasons.join(' ')}`);
  const { displayName, webUiClient, webUiStyle, secrets } = parsed.manifest;
  const bytesOf = (relative: string | undefined): Uint8Array | undefined => {
    const file = relative === undefined ? null : extensionPackageFile(pkgDir, relative);
    return file ? new Uint8Array(readFileSync(file)) : undefined;
  };
  const client = bytesOf(webUiClient);
  const style = client && bytesOf(webUiStyle);
  const icon = extensionIconFile(pkgDir, pkg);
  return {
    entry: resolveExtensionEntry(pkgDir, pkg),
    package: {
      name: pkg.name ?? '', version: pkg.version ?? '0',
      ...(displayName ? { displayName } : {}),
      ...(pkg.description ? { description: pkg.description } : {}),
      ...(pkg.os ? { os: pkg.os } : {}),
    },
    secrets: secrets ?? [],
    assets: {
      ...(client ? { client } : {}),
      ...(style ? { style } : {}),
      ...(icon ? { icon: { bytes: new Uint8Array(readFileSync(icon.file)), mime: icon.type } } : {}),
    },
  };
}
