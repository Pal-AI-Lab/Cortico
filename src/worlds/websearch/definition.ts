import { fileURLToPath } from 'node:url';
import { describeTools, type WorldDefinition } from '../../world.ts';
import { ContextEngineProxy } from '../../world-engine/context-proxy.ts';
import { type WebSearchConfigSection, WEBSEARCH_DEFAULTS, WEBSEARCH_SECRETS } from './config.ts';
import { createWebSearchWorld, WEBSEARCH_TOOL_DECLS } from './world.ts';

const ENGINE_ENTRY = fileURLToPath(new URL('./engine-child.ts', import.meta.url));

export const WEBSEARCH: WorldDefinition<WebSearchConfigSection> = {
  id: 'websearch',
  label: 'WebSearch',
  defaults: () => ({ ...WEBSEARCH_DEFAULTS }),
  create: (ctx) =>
    new ContextEngineProxy({
      ctx,
      create: createWebSearchWorld,
      entry: ENGINE_ENTRY,
      label: 'WebSearch',
      secretNames: Object.values(WEBSEARCH_SECRETS),
    }),
  describe: {
    tools: describeTools(WEBSEARCH_TOOL_DECLS, {
      web_search: {
        zh: '用 Brave Search 或 DeepSeek 搜网页，拿回带来源的几条结果。',
        en: 'Searches the web through Brave Search or DeepSeek and returns a few results with sources.',
      },
    }),
    events: [],
  },
};
