/** 主进程中的控制台 World 代理。对话连接、广播和工具在引擎子进程;这里多出在线人数这一个读数。 */
import { fileURLToPath } from 'node:url';
import type { WorldContext } from '../../world.ts';
import { ContextEngineProxy } from '../../world-engine/context-proxy.ts';
import type { ConsoleConfigSection } from './config.ts';
import type { EngineState } from './engine-ipc.ts';
import { CONSOLE_IMAGE_MIMES, createConsoleWorld, type ConsoleWorld } from './world.ts';

const ENGINE_ENTRY = fileURLToPath(new URL('./engine-child.ts', import.meta.url));

export class ConsoleWorldProxy extends ContextEngineProxy<ConsoleConfigSection, EngineState> {
  constructor(ctx: WorldContext<ConsoleConfigSection>) {
    super({ ctx, create: createConsoleWorld, entry: ENGINE_ENTRY, label: 'Console', acceptsMimes: CONSOLE_IMAGE_MIMES });
  }

  /** 还开着的对话连接数:子进程每秒随状态报一次;它没报过时数接在主进程实例上的连接。 */
  onlineCount(): number {
    return this.state?.online ?? (this.shell as ConsoleWorld).onlineCount();
  }
}
