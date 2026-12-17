import { BLOCK_FIELDS, isConnectionEditorBlock, type ConnectionLayoutGroup, type ConnectionLayoutItem } from '../../../shared/webui-protocol.ts';
import type { Module } from './types.ts';
import { S } from './strings.ts';

/** One group as the editor draws it; `description` comes with a module section laid out by its blocks. */
export type Group = ConnectionLayoutGroup & { description?: string };

/**
 * The fields each editor block stands for, for a module without a layout of its own, with the
 * editor's own title. The protocol block also holds the module's own fields.
 */
const BLOCK_TITLES: Record<keyof typeof BLOCK_FIELDS, () => string> = {
  'connection-endpoint': () => S.connection, 'connection-model': () => S.modelSection, 'connection-pricing': () => S.pricing, 'connection-protocol': () => S.advanced,
};

/** Request knobs the advanced block holds even when the module's own panels draw its other fields. */
const REQUEST_OPTIONS = ['protocol', 'endpointPath', 'extraHeaders', 'extraBody'];

/**
 * The module's layout, or the one its editor blocks stand for, in the order of its sections. There
 * the advanced block takes the module's own fields; with panels of its own, only its request knobs
 * and object fields, the rest being the panels' to draw.
 */
export function layoutOf(module: Module, schema: ReadonlyMap<string, { type?: unknown }>): Group[] {
  if (module.layout) return [...module.layout];
  const ownPanels = module.sections.some(section => !section.builtin);
  const options = [...schema].filter(([path, property]) => !ownPanels || property.type === 'object' || REQUEST_OPTIONS.includes(path.split('.').at(-1)!)).map(([path]) => path);
  return module.sections.map((section): Group => {
    const block = isConnectionEditorBlock(section.builtin) ? section.builtin : undefined;
    if (!block) return { id: section.id, title: section.title, description: section.description, defaultOpen: section.defaultOpen, items: [{ panel: section.id }] };
    const items: ConnectionLayoutItem[] = BLOCK_FIELDS[block].map(field => ({ field }));
    if (block === 'connection-protocol') items.push(...options.map(option => ({ option })));
    return { id: section.id, title: BLOCK_TITLES[block](), defaultOpen: section.defaultOpen, items };
  });
}
