import type { en } from './strings.ts';

export const zhHant: Partial<typeof en> = {
  memory: '記憶',
  cognitionTitle: '後台構思（代想）',
  cognitionDesc: '允許 World 請求後台構思並接收結果。同一時刻處理一項，前台繼續執行。費用與用量記入「代想」session。',
  cognitionEnabled: '允許 World 請託後台思考',
  cognitionEnabledDesc: '打開後，World 可以請 bot 想事情（如 Minecraft 的藍圖設計），用主檔模型，最多 8 輪工具迴圈，整體 15 分鐘封頂。關閉後 World 看不到這個能力，各自改用自己的辦法。改完立刻生效。',
  dreamSession: '夢（交接後台整理）',
  cognitionSession: '代想（World 請託的後台構思）',
};
