/** 引擎代理测试用的 World:每个成员的应答都带着它是在哪个实例上、读到了什么。 */
import { appendFileSync } from 'node:fs';
import type { CandidateProjector, ToolCallContext, World, WorldHost } from '../../../src/core/types.ts';
import type { WorldContext, WorldSection } from '../../../src/world.ts';

export interface ProbeSection extends WorldSection {
  greeting: string;
  count: number;
}

export const PROBE_SECRET = 'PROBE_KEY';
export const PROBE_MIME = 'image/png';

export function createProbeWorld(ctx: WorldContext<ProbeSection>): World {
  let started = false;
  let starts = 0;
  let turns = 0;
  let host: WorldHost | null = null;
  const where = (): string => (started ? 'started' : 'idle');
  const tool = (name: string, handler: (toolCtx: ToolCallContext) => Promise<string>) => ({
    name,
    description: name,
    parameters: { type: 'object' as const, properties: {} },
    tags: [],
    handler: (_args: Record<string, unknown>, toolCtx: ToolCallContext) => handler(toolCtx),
  });
  const ts = '2026-08-27T21:00:00+08:00';
  const project: CandidateProjector = (candidates) => [{
    candidateIndexes: candidates.map((_, index) => index),
    event: { type: 'probe.picked', text: `[picked:${where()}:${(candidates[0].value as { n: number }).n}]` },
  }];
  const bornWith = ctx.cfg.greeting;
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
      tool('probe_crash', async () => process.exit(1)),
      tool('probe_throw_later', async () => {
        setTimeout(() => { throw new Error('probe uncaught'); }, 10);
        return 'armed';
      }),
      tool('probe_pid', async () => String(process.pid)),
      tool('probe_undeclared_secret', async () => ctx.secret('PROBE_OTHER')),
      // 构造时定下的声明:主进程实例和子进程里的实例各按自己创建时的配置决定有没有这条。
      ...(bornWith === 'extra-tool' ? [tool('probe_extra', async () => where())] : []),
      tool('probe_facts', async () => {
        const facts = host!.modelFacts;
        return `${facts.model()}:${facts.accepts(PROBE_MIME)}:${facts.contextWindow()}`;
      }),
      tool('probe_turns', async () => String(turns)),
      tool('probe_queue', async (toolCtx) => {
        toolCtx.queueExternalEvents?.([{ cursor: 7, ts, type: 'probe.queued', source: ctx.id, origin: 'external', text: 'queued' }]);
        return 'queued';
      }),
      tool('probe_blob_event', async () => {
        const event = await host!.pushEvent({
          type: 'probe.pic', ts, source: ctx.id, text: 'pic',
          blobs: [{ bytes: Uint8Array.of(1, 2, 3), mime: PROBE_MIME, fallbackText: 'pic' }],
        });
        const blob = await host!.blobAsync!(event.blobs![0].handle);
        const stored = await host!.storeAsync!.get(event.cursor);
        const missing = await host!.storeAsync!.get(event.cursor + 1000);
        return `${[...blob!.bytes].join(',')}:${blob!.mime}:${stored!.text === event.text}:${missing === undefined}`;
      }),
      tool('probe_candidate', async () => {
        await host!.pushCandidate!({
          sourceEvents: [{ type: 'probe.raw', ts, text: 'raw' }],
          gateText: 'raw',
          value: { n: 7 },
          project,
        }, { trigger: 'flush' });
        return 'pushed';
      }),
    ],
    webUi: (language = 'zh') => ({
      label: 'Probe',
      lamps: [{ label: 'probe', state: started ? 'online' as const : 'offline' as const, hint: language }],
      invoke: async (_panel, method) => `${where()}:${method}:${language}`,
      storage: [{
        key: 'probe',
        label: 'probe',
        kind: 'memory' as const,
        stat: () => `${where()}:${language}`,
        clear: async () => `cleared:${where()}:${language}`,
      }],
    }),
    onTurnEnded: () => { turns += 1; },
    shutdownVerification: (language) => [{
      key: 'probe', label: 'probe', status: 'verified-ended', detail: `${language}:starts=${starts}`, manualAction: '',
    }],
    start: async (h) => {
      host = h;
      started = true;
      starts += 1;
    },
    stop: async () => {
      started = false;
      const mode = ctx.cfg.greeting;
      if (mode === 'stop-fails') throw new Error('probe stop failed');
      if (mode === 'stop-hangs') await new Promise<void>(() => { setInterval(() => undefined, 1000); });
      if (mode === 'stop-throws') setTimeout(() => { throw new Error('late socket error'); }, 50);
      // 停止时还有一条没等到回执的事件
      if (mode.startsWith('stop-log:')) await host!.pushEvent({ type: 'probe.last', ts, source: ctx.id, text: 'last' }).catch(() => undefined);
      if (mode === 'stop-throws' || mode.startsWith('stop-log:')) await new Promise((resolve) => { setTimeout(resolve, 400); });
      if (mode.startsWith('stop-log:')) appendFileSync(mode.slice('stop-log:'.length), 'stopped');
    },
  };
}
