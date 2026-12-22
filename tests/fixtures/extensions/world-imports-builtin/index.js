import { pbDecode } from 'cortico/worlds/bilibili/protobuf.ts';

export default {
  id: 'imports-builtin',
  label: '借内建 World 的 World',
  defaults: () => ({ enabled: false }),
  create: () => ({
    id: 'imports-builtin',
    envPromptVars: () => ({ fields: String(pbDecode(new Uint8Array())?.length) }),
    tools: () => [],
    start: async () => {},
    stop: async () => {},
  }),
};
