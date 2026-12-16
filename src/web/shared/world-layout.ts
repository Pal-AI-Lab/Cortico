/**
 * 「我的 World」的分组与顺序。浏览器与 WebUI 服务端共用这份形状，服务端写入前用这里的校验；条目键是
 * `WorldLibraryItem.key`(扩展包名或 `world:<id>`),可以是没装上的扩展。
 */

export interface WorldGroup { id: string; name: string; collapsed: boolean; items: string[] }
export interface WorldLayout {
  /** 顶层顺序：条目键与 `group:<id>`。 */
  top: string[];
  groups: Record<string, WorldGroup>;
}

export const WORLD_LAYOUT_VERSION = 1;
const GROUP_PREFIX = 'group:';

export type WorldLayoutProblem =
  | { kind: 'shape' }
  | { kind: 'duplicate'; key: string }
  | { kind: 'missingGroup'; token: string };

/**
 * 校验并规范化一份布局。`version` 缺省或为 1;野键丢掉，`top` 里没有的分组接到末尾。
 * 同一个键出现两次、`group:<id>` 指向不存在的分组、形状不对时给出问题，不做修补。
 */
export function parseWorldLayout(value: unknown): { layout: WorldLayout } | { problem: WorldLayoutProblem } {
  const shape = { problem: { kind: 'shape' } } as const;
  if (!isRecord(value) || (value.version !== undefined && value.version !== WORLD_LAYOUT_VERSION)) return shape;
  if (!isStrings(value.top) || !isRecord(value.groups)) return shape;
  const entries: [string, WorldGroup][] = [];
  for (const [id, group] of Object.entries(value.groups)) {
    if (!id || !isRecord(group) || typeof group.name !== 'string' || !isStrings(group.items)) return shape;
    if (group.collapsed !== undefined && typeof group.collapsed !== 'boolean') return shape;
    entries.push([id, { id, name: group.name, collapsed: group.collapsed === true, items: [...group.items] }]);
  }
  // fromEntries 与 hasOwn:分组 id 可以是 `__proto__`、`constructor` 这类名字。
  const groups: Record<string, WorldGroup> = Object.fromEntries(entries);
  const seen = new Set<string>();
  for (const key of [...value.top, ...Object.values(groups).flatMap(group => group.items)]) {
    if (!key) return shape;
    if (seen.has(key)) return { problem: { kind: 'duplicate', key } };
    seen.add(key);
  }
  for (const group of Object.values(groups)) if (group.items.some(key => key.startsWith(GROUP_PREFIX))) return shape;
  for (const token of value.top) {
    if (token.startsWith(GROUP_PREFIX) && !Object.hasOwn(groups, token.slice(GROUP_PREFIX.length))) return { problem: { kind: 'missingGroup', token } };
  }
  const top = [...value.top];
  for (const id of Object.keys(groups)) if (!seen.has(GROUP_PREFIX + id)) top.push(GROUP_PREFIX + id);
  return { layout: { top, groups } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}
