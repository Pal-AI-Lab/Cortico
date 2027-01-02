/**
 * Edits to the arrangement of the World library. The layout belongs to the deployment
 * (`GET`/`POST /api/worlds/layout`); this window's localStorage holds only the record kept before
 * that, read once while the deployment has none.
 */
import type { WorldGroup, WorldLayout } from '../../../shared/world-layout.ts';

export type { WorldGroup, WorldLayout };
export type LayoutEntry = { key: string } | { group: WorldGroup; keys: string[] };

export const LEGACY_LAYOUT_STORAGE_KEY = 'cortico.world-groups.v1';
/** The deployment's file name and format version, which an exported file keeps. */
export const LAYOUT_FILE_NAME = 'world-layout.json';
export const LAYOUT_VERSION = 1;
const groupToken = (id: string) => `group:${id}`;
const groupOf = (token: string) => token.startsWith('group:') ? token.slice(6) : undefined;

function emptyLayout(): WorldLayout { return { top: [], groups: {} }; }

/**
 * The record this window kept before the layout moved to the deployment. It is left in place. A key
 * that appears more than once keeps one place (in a group before the top level), since the deployment
 * refuses such a layout.
 */
export function readLegacyLayout(storage: Pick<Storage, 'getItem'> | undefined): WorldLayout | undefined {
  try {
    const value = JSON.parse(storage?.getItem(LEGACY_LAYOUT_STORAGE_KEY) ?? 'null');
    if (!value || !Array.isArray(value.top) || typeof value.groups !== 'object' || !value.groups) return undefined;
    const seen = new Set<string>();
    const first = (key: unknown): key is string => typeof key === 'string' && !!key && !seen.has(key) && !!seen.add(key);
    const entries: [string, WorldGroup][] = [];
    for (const [id, group] of Object.entries(value.groups as Record<string, Partial<WorldGroup>>)) {
      if (id && typeof group?.name === 'string' && Array.isArray(group.items)) entries.push([id, { id, name: group.name, collapsed: !!group.collapsed, items: group.items.filter(key => typeof key === 'string' && !groupOf(key) && first(key)) }]);
    }
    const groups: Record<string, WorldGroup> = Object.fromEntries(entries);
    return { top: value.top.filter((token: unknown): token is string => first(token) && (!groupOf(token) || Object.hasOwn(groups, groupOf(token)!))), groups };
  } catch { return undefined; }
}

/**
 * Places `keys` by the layout. Keys the layout has never seen go first, by name; with no saved
 * layout at all, the given order is kept. Returns the entries to draw and the layout that records
 * every key.
 */
export function arrangeLayout(saved: WorldLayout | undefined, keys: readonly string[], nameOf: (key: string) => string): { entries: LayoutEntry[]; layout: WorldLayout } {
  const layout: WorldLayout = saved ? { top: [...saved.top], groups: Object.fromEntries(Object.entries(saved.groups).map(([id, group]) => [id, { ...group, items: [...group.items] }])) } : emptyLayout();
  const known = new Set([...layout.top, ...Object.values(layout.groups).flatMap(group => group.items)]);
  const fresh = keys.filter(key => !known.has(key));
  if (saved) fresh.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  layout.top = saved ? [...fresh, ...layout.top] : [...keys];
  for (const id of Object.keys(layout.groups)) if (!layout.top.includes(groupToken(id))) layout.top.push(groupToken(id));
  const present = new Set(keys);
  const entries: LayoutEntry[] = layout.top.flatMap((token): LayoutEntry[] => {
    const id = groupOf(token);
    if (id) return [{ group: layout.groups[id], keys: layout.groups[id].items.filter(key => present.has(key)) }];
    return present.has(token) ? [{ key: token }] : [];
  });
  return { entries, layout };
}

/** Every item key the layout holds, at the top level and in the groups. */
export function layoutKeys(layout: WorldLayout): string[] {
  return [...layout.top, ...Object.values(layout.groups).flatMap(group => group.items)].filter(token => groupOf(token) === undefined);
}

/** A copy of the layout with only the items in `keys`; every group stays. */
export function layoutOf(layout: WorldLayout, keys: ReadonlySet<string>): WorldLayout {
  return {
    top: layout.top.filter(token => groupOf(token) !== undefined || keys.has(token)),
    groups: Object.fromEntries(Object.entries(layout.groups).map(([id, group]) => [id, { ...group, items: group.items.filter(key => keys.has(key)) }])),
  };
}

/** Takes an item out of the layout, so it is placed as a new one when it comes back. */
export function forgetItem(layout: WorldLayout, key: string): void {
  layout.top = layout.top.filter(token => token !== key);
  for (const group of Object.values(layout.groups)) group.items = group.items.filter(item => item !== key);
}

/** Moves an item into a group (or the top level when `groupId` is null), before `before` or at the end. */
export function moveItem(layout: WorldLayout, key: string, groupId: string | null, before: string | null): void {
  forgetItem(layout, key);
  const list = groupId ? layout.groups[groupId].items : layout.top;
  const at = before === null ? -1 : list.indexOf(before);
  list.splice(at < 0 ? list.length : at, 0, key);
}

/** Moves a group at the top level, before the item key or `group:<id>` token `before`, or to the end. */
export function moveGroup(layout: WorldLayout, id: string, before: string | null): void {
  const token = groupToken(id);
  layout.top = layout.top.filter(item => item !== token);
  const at = before === null ? -1 : layout.top.indexOf(before);
  layout.top.splice(at < 0 ? layout.top.length : at, 0, token);
}

export function addGroup(layout: WorldLayout, name: string, id: string): WorldGroup {
  const group = { id, name, collapsed: false, items: [] };
  layout.groups[id] = group; layout.top.unshift(groupToken(id));
  return group;
}

/** Removes the group; its items take its place at the top level. */
export function removeGroup(layout: WorldLayout, id: string): void {
  const group = layout.groups[id];
  if (!group) return;
  const at = layout.top.indexOf(groupToken(id));
  layout.top.splice(at < 0 ? layout.top.length : at, 1, ...group.items);
  delete layout.groups[id];
}

export { groupToken };
