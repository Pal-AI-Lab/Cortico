import type { LLMProviderEntry } from '../../core/types.ts';
import type { Language } from '../../core/language.ts';
import type { ProviderInstance } from '../base.ts';
import type { ConnectionLayoutGroup, WebUiPageContribution } from '../../web/shared/webui-protocol.ts';
// the endpoint editor's fields and layout, which the browser reads too
export { BLOCK_FIELDS, CONNECTION_FIELDS, type ConnectionField, type ConnectionLayoutGroup, type ConnectionLayoutItem } from '../../web/shared/webui-protocol.ts';

/** Output token limit for the connectivity probe and module probes. */
export const PROBE_MAX_OUTPUT_TOKENS = 256;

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
