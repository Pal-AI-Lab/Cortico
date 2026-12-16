/** WebSearch 引擎子进程入口。 */
import { runContextEngine } from '../../world-engine/context-child.ts';
import { createWebSearchWorld } from './world.ts';

runContextEngine(createWebSearchWorld);
