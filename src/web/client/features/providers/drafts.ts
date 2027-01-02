import type { Editing } from './types.ts';

/** The first new card's id; more take `/new-2`, `/new-3`. No connection's name holds a slash. */
const NEW_DRAFT_ID = '/new';
export const isNewDraft = (id: string): boolean => id.startsWith(NEW_DRAFT_ID);
export const newDraftId = (used: readonly string[]): string => freeName(NEW_DRAFT_ID, used);

/** `base`, or `base-2`, `base-3`… when `names` has it, compared without case. */
export function freeName(base: string, names: readonly string[]): string {
  const used = new Set(names.map(name => name.toLowerCase()));
  let name = base;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-${n}`;
  return name;
}

/** Drafts by card: a connection's under its name, a new card's under its id. They are scoped to the deployment and never retain API Key input. */
export function providerDrafts(storage: Storage, scope: string) {
  const key = `cortico:provider-drafts:v2:${scope}`;
  let values: Record<string, Editing> = Object.create(null);
  try { values = JSON.parse(storage.getItem(key) ?? '{}'); } catch { /* A corrupt draft does not block saved connections. */ }
  if (!values || typeof values !== 'object' || Array.isArray(values)) values = Object.create(null);
  else values = Object.assign(Object.create(null), values);
  const persist = () => storage.setItem(key, JSON.stringify(values));
  return {
    /** The new cards' ids, oldest first. */
    newIds: (): string[] => Object.keys(values).filter(isNewDraft),
    get(name: string): Editing | null {
      const value = values[name];
      return value && typeof value.name === 'string' && value.entry && typeof value.entry.kind === 'string' && value.raw
        ? structuredClone({ ...value, secretValue: '' }) : null;
    },
    set(id: string, value: Editing): void { values[id] = structuredClone({ ...value, secretValue: '' }); persist(); },
    remove(name: string): void { delete values[name]; persist(); },
    has(name: string): boolean { return !!values[name]; },
  };
}
