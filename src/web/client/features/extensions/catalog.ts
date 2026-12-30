/**
 * World catalog categories. The market index defines them (`categories` in `index.json`, served by Core in the
 * search response, in display order); each groups the function tags it names. A package belongs to every category
 * one of its tags falls in, and to `other` when it has none of them. `all` and `other` are the client's own.
 */
export interface CatalogCategoryEntry { id: string; label: string; hint: string; tags: readonly string[] }

/** `all`, a category id from the index, or `other`. */
export type CatalogCategory = string;

/** Every category the catalog offers, in order: `all`, the index's, `other`. */
export const catalogCategoryIds = (list: readonly CatalogCategoryEntry[] = []): CatalogCategory[] => ['all', ...list.map(entry => entry.id), 'other'];

/** Function tags pick the category, so the tag filters beneath it leave them out. */
export const isFunctionTag = (list: readonly CatalogCategoryEntry[] = [], id: string): boolean => list.some(entry => entry.tags.includes(id));

/** A category the index does not define (any more) holds nothing. */
export function inCatalogCategory(list: readonly CatalogCategoryEntry[] = [], tags: readonly string[] | undefined, category: CatalogCategory): boolean {
  if (category === 'all') return true;
  if (category === 'other') return !(tags ?? []).some(id => isFunctionTag(list, id));
  const members = list.find(entry => entry.id === category)?.tags ?? [];
  return (tags ?? []).some(id => members.includes(id));
}

type CategoryTone = 'green' | 'lilac' | 'peach' | 'yellow';

const TONES: Partial<Record<CatalogCategory, CategoryTone>> = {
  chat: 'green', game: 'lilac', streaming: 'peach', companion: 'yellow', media: 'green',
  creative: 'lilac', web: 'yellow', computer: 'peach', diagnostics: 'green', other: 'lilac',
};
const CYCLE: readonly CategoryTone[] = ['green', 'lilac', 'peach', 'yellow'];
/**
 * 类别按钮上图标的色调。类别由市场索引定义，这里只给已知的类别配好色;索引里新加的类别按它在列表里的位置 `at` 轮着取。
 */
export const categoryTone = (id: CatalogCategory, at: number): CategoryTone => TONES[id] ?? CYCLE[((at % CYCLE.length) + CYCLE.length) % CYCLE.length]!;
