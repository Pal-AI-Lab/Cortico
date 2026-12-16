/** 引擎代理测试用的 World:每个成员的应答都带着它是在哪个实例上、读到了什么。 */
import type { World } from '../../../src/core/types.ts';
import type { WorldContext, WorldSection } from '../../../src/world.ts';

export interface ProbeSection extends WorldSection {
  greeting: string;
  count: number;
}

export const PROBE_SECRET = 'PROBE_KEY';

export function createProbeWorld(ctx: WorldContext<ProbeSection>): World {
  let started = false;
  const where = (): string => (started ? 'started' : 'idle');
  const tool = (name: string, handler: () => Promise<string>) => ({
    name,
    description: name,
    parameters: { type: 'object' as const, properties: {} },
    tags: [],
    handler,
  });
  return {
    id: ctx.id,
    envPromptVars: () => ({ 'probe.where': where() }),
    tools: () => [
      tool('probe_read', async () => `${where()}:${ctx.cfg.greeting}:${ctx.secret(PROBE_SECRET)}`),
      tool('probe_persist', async () => {
        ctx.persist({ count: ctx.cfg.count + 1 });
        return String(ctx.cfg.count);
      }),
      tool('probe_store_secret', async () => {
        ctx.storeSecret(PROBE_SECRET, 'from-engine');
        return ctx.secret(PROBE_SECRET);
      }),
      tool('probe_restart', async () => {
        void ctx.restart();
        return 'asked';
      }),
      tool('probe_undeclared_secret', async () => ctx.secret('PROBE_OTHER')),
    ],
    webUi: (language = 'zh') => ({
      label: 'Probe',
      lamps: [{ label: 'probe', state: started ? 'online' as const : 'offline' as const, hint: language }],
      invoke: async (_panel, method) => `${where()}:${method}:${language}`,
      storage: [{
        key: 'probe',
        label: 'probe',
        kind: 'memory' as const,
        stat: () => where(),
        clear: async () => `cleared:${where()}`,
      }],
    }),
    start: async () => { started = true; },
    stop: async () => { started = false; },
  };
}
