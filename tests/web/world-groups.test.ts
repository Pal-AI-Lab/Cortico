/** The World library's saved arrangement (`console/advanced/features/worlds/groups.ts`). */
import { describe, expect, it } from 'vitest';
import { addGroup, arrangeLayout, layoutKeys, layoutOf, moveGroup, moveItem, readLegacyLayout, removeGroup, LEGACY_LAYOUT_STORAGE_KEY } from '../../src/web/client/features/worlds/groups.ts';

const names: Record<string, string> = { a: 'Alpha', b: 'Beta', c: 'Gamma', d: 'Delta', e: 'Epsilon' };
const name = (key: string) => names[key] ?? key;
const shape = (entries: ReturnType<typeof arrangeLayout>['entries']) => entries.map(entry => 'key' in entry ? entry.key : `${entry.group.name}[${entry.keys.join(',')}]`);

describe('World library layout', () => {
  it('keeps the given order the first time, then puts unseen keys first by name', () => {
    const first = arrangeLayout(undefined, ['c', 'a', 'b'], name);
    expect(shape(first.entries)).toEqual(['c', 'a', 'b']);
    const next = arrangeLayout(first.layout, ['c', 'a', 'b', 'e', 'd'], name);
    expect(shape(next.entries)).toEqual(['d', 'e', 'c', 'a', 'b']);
  });
  it('moves rows into and out of groups and moves whole groups', () => {
    const { layout } = arrangeLayout(undefined, ['a', 'b', 'c'], name);
    addGroup(layout, 'Chat', 'g');
    moveItem(layout, 'c', 'g', null);
    moveItem(layout, 'a', 'g', 'c');
    expect(shape(arrangeLayout(layout, ['a', 'b', 'c'], name).entries)).toEqual(['Chat[a,c]', 'b']);
    moveGroup(layout, 'g', null);
    moveItem(layout, 'c', null, 'b');
    expect(shape(arrangeLayout(layout, ['a', 'b', 'c'], name).entries)).toEqual(['c', 'b', 'Chat[a]']);
  });
  it('keeps an empty group and returns a removed group\'s rows to its place', () => {
    const { layout } = arrangeLayout(undefined, ['a', 'b'], name);
    addGroup(layout, 'Empty', 'e1');
    expect(shape(arrangeLayout(layout, ['a', 'b'], name).entries)).toEqual(['Empty[]', 'a', 'b']);
    moveItem(layout, 'b', 'e1', null);
    moveGroup(layout, 'e1', 'a');
    removeGroup(layout, 'e1');
    expect(shape(arrangeLayout(layout, ['a', 'b'], name).entries)).toEqual(['b', 'a']);
  });
  it('copies the layout with only some of its items, keeping every group', () => {
    const layout = { top: ['a', 'group:g', 'b'], groups: { g: { id: 'g', name: 'G', collapsed: false, items: ['c', 'd'] } } };
    expect(layoutKeys(layout)).toEqual(['a', 'b', 'c', 'd']);
    expect(layoutOf(layout, new Set(['b', 'd']))).toEqual({ top: ['group:g', 'b'], groups: { g: { ...layout.groups.g, items: ['d'] } } });
    expect(layout.top).toHaveLength(3);
  });

  it('skips rows that are gone without forgetting their place', () => {
    const { layout } = arrangeLayout(undefined, ['a', 'b', 'c'], name);
    expect(shape(arrangeLayout(layout, ['a', 'c'], name).entries)).toEqual(['a', 'c']);
    expect(shape(arrangeLayout(layout, ['a', 'b', 'c'], name).entries)).toEqual(['a', 'b', 'c']);
  });
  it('reads the record this window kept before, and nothing from a malformed one', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null };
    const { layout } = arrangeLayout(undefined, ['a'], name);
    addGroup(layout, 'Kept', 'k'); layout.groups.k.collapsed = true;
    store.set(LEGACY_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    expect(readLegacyLayout(storage)).toEqual(layout);
    store.set(LEGACY_LAYOUT_STORAGE_KEY, '{"top":"x"}');
    expect(readLegacyLayout(storage)).toBeUndefined();
  });
  it('keeps one place for a key the old record has twice, so the deployment accepts it', () => {
    const storage = { getItem: () => JSON.stringify({ top: ['a', 'group:g', 'a', 'group:g', 'group:gone', ''], groups: { g: { name: 'G', items: ['b', 'a', 'b', 'group:g'] } } }) };
    expect(readLegacyLayout(storage)).toEqual({ top: ['group:g'], groups: { g: { id: 'g', name: 'G', collapsed: false, items: ['b', 'a'] } } });
  });
});
