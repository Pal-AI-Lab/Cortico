/**
 * Minecraft 引擎子进程运行 Mineflayer、寻路、执行器和 World 心跳。主进程与它之间的消息见
 * `src/world-engine/ipc.ts`;这里是 Minecraft 自己的初始化参数和随状态上报的数据。
 */
import type { EngineInit as BaseEngineInit } from '../../world-engine/ipc.ts';
import type { MinecraftConfigSection } from './config.ts';

/** 构造引擎子进程 World 的一次性参数。 */
export interface EngineInit extends BaseEngineInit<MinecraftConfigSection> {
  timezone: string;
  botName: string;
  /** 账本目录 data/;null = 只在内存 */
  dataDir: string | null;
}

export interface EngineState {
  /** 环境提示词的世界身份一行,按当前连接的目标算 */
  worldLine: string;
}
