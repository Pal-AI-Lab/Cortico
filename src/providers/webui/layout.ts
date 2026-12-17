import { CONNECTION_FIELDS, type ConnectionLayoutGroup, type ConnectionLayoutItem } from './types.ts';

/**
 * A module's layout as the browser gets it, and why each part of it was left out. Kept: groups and
 * entries of the shapes `ConnectionLayoutItem` names, panels among the page's own. Left out: an entry
 * of another shape, a group without a well-formed id, a title or a list of items, and a group whose id
 * came before (the editor keys folding by it). A layout that is not a list is none. The server sends
 * `layout`; `pnpm check:extension` shows `problems` to the module's author.
 */
export function readLayout(layout: unknown, panels: ReadonlyArray<{ id: string; builtin?: string }>): { layout?: ConnectionLayoutGroup[]; problems: string[] } {
  if (layout === undefined) return { problems: [] };
  if (!Array.isArray(layout)) return { problems: ['webUi().layout is not a list; the editor ignores it and lays the endpoint out by its panels.'] };
  const problems: string[] = [];
  const fields = new Set<string>(CONNECTION_FIELDS);
  const own = new Set(panels.filter(panel => !panel.builtin).map(panel => panel.id));
  const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
  const show = (value: unknown) => JSON.stringify(value) ?? String(value);
  const item = (value: any, where: string): ConnectionLayoutItem | null => {
    if (value && typeof value === 'object') {
      if ('field' in value) {
        if (fields.has(value.field)) return { field: value.field };
        problems.push(`${where}: "${value.field}" is not a framework field (${CONNECTION_FIELDS.join(', ')}); the entry is left out.`);
        return null;
      }
      if ('panel' in value) {
        if (text(value.panel) && own.has(value.panel)) return { panel: value.panel };
        problems.push(`${where}: panel "${value.panel}" is not among webUi().panels; declare it there too. The entry is left out.`);
        return null;
      }
      if (text(value.option)) return { option: value.option };
      if (text(value.caption)) return { caption: value.caption };
    }
    problems.push(`${where}: ${show(value)} is none of { field }, { option }, { panel }, { caption }; the entry is left out.`);
    return null;
  };
  const ids = new Set<string>();
  const kept: ConnectionLayoutGroup[] = [];
  layout.forEach((group: any, index) => {
    const where = `layout group ${index + 1}${text(group?.id) ? ` "${group.id}"` : ''}`;
    const fault = !group || typeof group !== 'object' ? 'is not an object'
      : !/^[a-z0-9-]+$/.test(group.id) ? 'needs an id of [a-z0-9-]'
      : !text(group.title) ? 'needs a title'
      : !Array.isArray(group.items) ? 'needs a list of items'
      : ids.has(group.id) ? 'repeats an id that came before' : null;
    if (fault) { problems.push(`${where} ${fault}; the group is left out.`); return; }
    ids.add(group.id);
    kept.push({
      id: group.id, title: group.title, ...(typeof group.defaultOpen === 'boolean' ? { defaultOpen: group.defaultOpen } : {}),
      items: group.items.map((value: unknown, i: number) => item(value, `${where}, item ${i + 1}`)).filter((value: ConnectionLayoutItem | null): value is ConnectionLayoutItem => value !== null),
    });
  });
  return { layout: kept, problems };
}
