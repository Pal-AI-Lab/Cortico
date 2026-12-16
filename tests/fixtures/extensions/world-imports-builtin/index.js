import { WEBSEARCH_DEFAULTS } from 'cortico/worlds/websearch/config.ts';

export default {
  id: 'imports-builtin',
  label: '借内建 World 的 World',
  defaults: () => ({ ...WEBSEARCH_DEFAULTS, enabled: false }),
  create: () => ({}),
};
