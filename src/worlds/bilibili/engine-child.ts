/** B 站直播间引擎子进程入口。 */
import { runContextEngine } from '../../world-engine/context-child.ts';
import { createBilibiliWorld } from './world.ts';

runContextEngine(createBilibiliWorld);
