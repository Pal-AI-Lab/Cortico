/**
 * 部署的「我的 World」布局：`<部署>/world-layout.json`,形状见 `shared/world-layout.ts`。
 * 文件在却读不成时给出原因，`GET /api/worlds/layout` 回 500,页面据此不回写。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { WORLD_LAYOUT_VERSION, parseWorldLayout, type WorldLayout, type WorldLayoutProblem } from './shared/world-layout.ts';
import { replaceFile } from '../core/fs-busy.ts';
import { readTextFile } from '../core/util.ts';

export const WORLD_LAYOUT_FILE = 'world-layout.json';

/** 文件在却读不成的原因：不是 JSON,或不是一份合法布局。 */
export type WorldLayoutReadProblem = WorldLayoutProblem | { kind: 'json'; message: string };

/** 没有文件时 `layout` 为 null。 */
export type DeploymentWorldLayout = { layout: WorldLayout | null } | { problem: WorldLayoutReadProblem };

export function readDeploymentWorldLayout(botDir: string): DeploymentWorldLayout {
  const file = join(botDir, WORLD_LAYOUT_FILE);
  if (!existsSync(file)) return { layout: null };
  try {
    return parseWorldLayout(JSON.parse(readTextFile(file)));
  } catch (err) {
    return { problem: { kind: 'json', message: err instanceof Error ? err.message : String(err) } };
  }
}

/** 校验通过才整份替换；不通过时文件不动，返回问题。 */
export function writeDeploymentWorldLayout(botDir: string, value: unknown): { layout: WorldLayout } | { problem: WorldLayoutProblem } {
  const parsed = parseWorldLayout(value);
  if ('layout' in parsed) replaceFile(join(botDir, WORLD_LAYOUT_FILE), JSON.stringify({ version: WORLD_LAYOUT_VERSION, ...parsed.layout }, null, 2) + '\n');
  return parsed;
}
