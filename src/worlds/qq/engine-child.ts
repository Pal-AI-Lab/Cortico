/** QQ 引擎子进程入口。 */
import { runContextEngine } from '../../world-engine/context-child.ts';
import { createQQWorld } from './world.ts';

runContextEngine(createQQWorld);
