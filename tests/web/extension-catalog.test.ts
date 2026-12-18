/** The World catalog's categories: the market index defines them, grouped from its function tags (`src/web/client/features/extensions/catalog.ts`). */
import { describe, expect, it } from 'vitest';
import { catalogCategoryIds, inCatalogCategory, isFunctionTag } from '../../src/web/client/features/extensions/catalog.ts';

const LIST = [
  { id: 'chat', label: 'Chat', hint: '', tags: ['im', 'qq'] },
  { id: 'media', label: 'Media', hint: '', tags: ['voice', 'video'] },
  { id: 'game', label: 'Games', hint: '', tags: ['game'] },
];

describe('World catalog categories', () => {
  it('lists all, the index categories in their order, then other', () => {
    expect(catalogCategoryIds(LIST)).toEqual(['all', 'chat', 'media', 'game', 'other']);
    expect(catalogCategoryIds(undefined)).toEqual(['all', 'other']);
  });
  it('puts a package in every category one of its tags names', () => {
    expect(inCatalogCategory(LIST, ['qq', 'voice'], 'chat')).toBe(true);
    expect(inCatalogCategory(LIST, ['qq', 'voice'], 'media')).toBe(true);
    expect(inCatalogCategory(LIST, ['qq', 'voice'], 'game')).toBe(false);
    // A category the index does not have holds nothing.
    expect(inCatalogCategory(LIST, ['qq'], 'study')).toBe(false);
  });
  it('collects packages without a function tag under other', () => {
    expect(inCatalogCategory(LIST, ['experimental', 'unsafe'], 'other')).toBe(true);
    expect(inCatalogCategory(LIST, undefined, 'other')).toBe(true);
    expect(inCatalogCategory(LIST, ['game'], 'other')).toBe(false);
    expect(inCatalogCategory(LIST, undefined, 'all')).toBe(true);
    // Without the index every package is in other.
    expect(inCatalogCategory(undefined, ['game'], 'other')).toBe(true);
  });
  it('treats exactly the grouped tags as function tags', () => {
    for (const entry of LIST) for (const id of entry.tags) expect(isFunctionTag(LIST, id)).toBe(true);
    expect(isFunctionTag(LIST, 'requires-key')).toBe(false);
  });
});
