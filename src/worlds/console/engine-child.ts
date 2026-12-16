/** 控制台 World 引擎子进程入口。 */
import { runContextEngine } from '../../world-engine/context-child.ts';
import type { EngineState } from './engine-ipc.ts';
import { createConsoleWorld } from './world.ts';

runContextEngine(createConsoleWorld, (world): EngineState => ({ online: world.onlineCount() }));
