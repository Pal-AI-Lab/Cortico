/** Minecraft 引擎子进程入口。 */
import { runEngine } from '../../world-engine/child.ts';
import type { MinecraftConfigSection } from './config.ts';
import type { EngineInit, EngineState } from './engine-ipc.ts';
import { MinecraftWorld } from './world.ts';

/** 未捕获异常后留给 `stop()` 的时间:服务端存档用。 */
const FATAL_DRAIN_MS = 8_000;
/** 推事件、取走待投事件等主进程回执的期限。 */
const HOST_CALL_MS = 10_000;

runEngine<MinecraftConfigSection, EngineInit, MinecraftWorld, EngineState>({
  create: (init) => new MinecraftWorld({
    cfg: init.cfg,
    timezone: init.timezone,
    botName: init.botName,
    ...(init.dataDir ? { dataDir: init.dataDir } : {}),
  }),
  state: (world) => ({ worldLine: world.worldLine() }),
  statusLanguages: ['zh', 'en'],
  fatalStopMs: FATAL_DRAIN_MS,
  hostCallMs: HOST_CALL_MS,
});
