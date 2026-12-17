import type { LLMProviderEntry } from '../../core/types.ts';
import type { Language } from '../../core/language.ts';
import type { ProviderInstance } from '../base.ts';
import type { WebUiPageContribution } from '../../web/shared/webui-protocol.ts';

/** Output token limit for the connectivity probe and module probes. */
export const PROBE_MAX_OUTPUT_TOKENS = 256;

/**
 * The endpoint fields the framework stores, by the names a layout places them under: `key` is the
 * key's value (written to the endpoint's `.env`), `secret` the name of the variable holding it,
 * `model`, `reasoning` (`thinking` with `reasoningEffort`), `temperature`, `maxTokens` and
 * `contextWindow` live in `spec`.
 */
export const CONNECTION_FIELDS = ['baseUrl', 'key', 'secret', 'multimodal', 'model', 'reasoning', 'serviceTier', 'temperature', 'maxTokens', 'contextWindow', 'pricing'] as const;
export type ConnectionField = (typeof CONNECTION_FIELDS)[number];

/**
 * One entry of a layout group: a framework field, one of the module's own fields (the path under
 * `options.`, as its `config()` declares it), one of its panels (by id, from `panels`), or a heading
 * over the entries that follow it in the group.
 */
export type ConnectionLayoutItem = { field: ConnectionField } | { option: string } | { panel: string } | { caption: string };

/** One group of the endpoint editor, its title in the WebUI language. */
export interface ConnectionLayoutGroup {
  /** Unique in the layout, `[a-z0-9-]`; the editor remembers a group's folding by it. */
  id: string;
  title: string;
  /** Folded at first when false; open when left out. */
  defaultOpen?: boolean;
  items: readonly ConnectionLayoutItem[];
}

/**
 * What a provider module adds to its WebUI page. `layout` places the endpoint's fields: the groups
 * in order, and in each the fields and panels in order. A framework field the layout leaves out is not
 * shown and is not required to save. A module without `layout` is laid out by the editor blocks of
 * `panels` (`CONNECTION_EDITOR_BLOCKS`), each standing for the fields in `BLOCK_FIELDS`.
 */
export interface ProviderWebUi extends Partial<WebUiPageContribution> {
  layout?: readonly ConnectionLayoutGroup[];
}

export interface ProviderWebUiHost {
  /** WebUI language for panel titles, receipts and error texts. */
  readonly language: Language;
  /** Configuration edits return to the browser draft; runtime mutations require a saved connection. */
  readonly editing?: boolean;
  entries(): Array<{ name: string; entry: LLMProviderEntry }>;
  instance(name: string): ProviderInstance;
  save(name: string, entry: LLMProviderEntry): void;
}
