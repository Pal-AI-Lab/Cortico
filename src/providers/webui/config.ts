import type { ConfigGroup } from '../../core/config-schema.ts';
import type { LLMProviderEntry } from '../../core/types.ts';
import type { Language } from '../../core/language.ts';
import type { WebUiPanelDecl } from '../../web/shared/webui-protocol.ts';
import { text } from './strings.ts';
import type { ConnectionField } from './types.ts';
import type { ConnectionEditorBlock } from '../../web/shared/webui-protocol.ts';

/**
 * The fields each editor block stands for, for a module without a layout. The protocol block also
 * holds the module's own request fields.
 */
export const BLOCK_FIELDS: Record<ConnectionEditorBlock, readonly ConnectionField[]> = {
  'connection-endpoint': ['baseUrl', 'key'],
  'connection-model': ['model', 'reasoning', 'serviceTier', 'multimodal', 'temperature', 'maxTokens', 'contextWindow'],
  'connection-pricing': ['pricing'],
  'connection-protocol': ['secret'],
};

/**
 * The editor's own sections with suggested wording. A module lists them among its panels,
 * in the order its workflow wants, and may override title and description; an editor may use
 * titles of its own.
 */
export function connectionBlocks(language: Language): Record<'endpoint' | 'model' | 'pricing' | 'protocol', WebUiPanelDecl> {
  const S = text(language);
  return {
    endpoint: { id: 'endpoint', title: S.endpointBlock, description: S.endpointBlockDescription, builtin: 'connection-endpoint', defaultOpen: true },
    model: { id: 'model', title: S.modelBlock, description: S.modelBlockDescription, builtin: 'connection-model', defaultOpen: true },
    pricing: { id: 'pricing', title: S.pricingBlock, builtin: 'connection-pricing', defaultOpen: false },
    protocol: { id: 'protocol', title: S.protocolBlock, description: S.protocolBlockDescription, builtin: 'connection-protocol', defaultOpen: false },
  };
}

export function connectionGroup(name: string, entry: LLMProviderEntry, language: Language): ConfigGroup {
  const S = text(language);
  const prefix = `providers.${name}.`;
  return {
    id: `llm.${entry.kind}.${name}.connection`,
    owner: `provider:${entry.kind}`,
    schema: {
      type: 'object', title: name, description: S.connectionDescription,
      properties: {
        [`${prefix}baseUrl`]: { type: 'string', title: S.baseUrl, 'x-hot': true },
        [`${prefix}secret`]: { type: 'string', title: S.secret, description: S.secretDescription, 'x-hot': true },
        [`${prefix}multimodal`]: { type: 'boolean', title: S.multimodal, 'x-hot': true },
        [`${prefix}maxRetryAfterMs`]: { type: 'integer', nullable: true, title: S.maxRetryAfter, description: S.maxRetryAfterDescription, 'x-scale': 1000, 'x-suffix': 's', 'x-hot': true },
      },
    },
  };
}
