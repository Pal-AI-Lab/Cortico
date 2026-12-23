/**
 * 读扩展市场当前的首屏数据,写到 `<根>/dist/market-snapshot.json`。把 Cortico 打进安装包的应用在打包时调它,
 * 连不上市场数据的机器第一次打开市场就用这一份(`src/extensions/market.ts` 的 `snapshotFile`)。每次现取,不进版本控制。
 *
 *   pnpm tsx scripts/market-snapshot.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ExtensionMarket, SNAPSHOT_FILE } from '../src/extensions/market.ts';
import { nullLogger } from '../src/core/util.ts';

export interface MarketSnapshotOptions { fetch?: typeof fetch }

/** 写好的文件路径与数据的生成时间;读不全时抛,不留下半份。 */
export async function writeMarketSnapshot(root: string, opts: MarketSnapshotOptions = {}): Promise<{ file: string; generated: string }> {
  const dist = join(root, 'dist');
  const snapshot = await new ExtensionMarket({ dir: dist, log: nullLogger(), ...opts }).snapshot();
  const file = join(dist, SNAPSHOT_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(snapshot));
  return { file, generated: snapshot.pointer.generated };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { file, generated } = await writeMarketSnapshot(resolve(import.meta.dirname, '..'));
  console.log(`${generated} 的市场数据 → ${file}`);
}
