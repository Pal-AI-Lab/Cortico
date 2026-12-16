/** 控制台 World 随状态上报给代理的自有数据;主进程与引擎子进程之间的消息见 `src/world-engine/ipc.ts`。 */
export interface EngineState {
  /** 还开着的对话连接数。 */
  online: number;
}
