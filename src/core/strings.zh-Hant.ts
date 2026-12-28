import type { coreGroupEn, validationEn } from './strings.ts';

export const coreGroupText: Partial<typeof coreGroupEn> = {
  title: '事件合批、推理與日誌',
  description: '',
  displayName: {
    title: '顯示名稱',
    description: 'WebUI 標題和 bot 發出的訊息用這個名字。WebUI 立即更新，執行中的 World 重新啟動後更新。',
  },
  quietGap: {
    title: '安靜視窗',
    description: '最後一個事件到達後等這麼久再投遞。達到時限或數量上限時會提前。',
  },
  minBatchAge: {
    title: '最短合批時間',
    description: '第一個事件到達後至少等這麼久。時限和數量上限優先。',
  },
  maxBatchAge: {
    title: '最長合批時間',
    description: '從第一項到達起，合批等待不超過此時長。',
  },
  maxBatchSize: {
    title: '單批上限',
    suffix: '條',
    description: '外部事件和候選達到這個數量就立即投遞。延遲產生正文的和隨批附帶的不計。',
  },
  keepPastThinking: {
    title: '保留歷史思維鏈',
    description: '開啟後，供應商可以傳回相容的歷史思維鏈，關閉後請求裡不帶。已儲存的會話不變。',
  },
  cancelRetryWaitOnProviderSwitch: {
    title: '切換供應商時結束重試等待',
    description: '開啟後，更換供應商時，等待重試的請求立即改用新供應商。正在產生的請求不受影響。',
  },
  logFile: {
    title: '日誌寫入磁碟門檻',
    description: '低於此層級的記錄不寫入 data/runs/<run>/log.jsonl。',
  },
  logStdout: {
    title: '日誌列印門檻',
    description: '低於這一級的記錄不印到標準輸出。',
  },
  logAreas: {
    title: '依區域覆蓋寫入磁碟門檻',
    description: '用逗號分隔「區域=層級」，如 `core.loop=trace,console=warn`，支援 `.*`。符合最長的一條生效，沒有符合的用預設門檻。',
  },
};

export const validationText: Partial<typeof validationEn> = {
  notNumber: (label: string) => `${label} 必須是數值`,
  below: (label: string, min: number) => `${label} 不能小於 ${min}`,
  above: (label: string, max: number) => `${label} 不能大於 ${max}`,
  notInEnum: (label: string, options: string) => `${label} 只能是 ${options}`,
  needsPair: (label: string) => `${label} 需要兩個數`,
  first: (label: string) => `${label} 第一項`,
  second: (label: string) => `${label} 第二項`,
  pairOrder: (label: string) => `${label} 的第一項不能大於第二項`,
  empty: (label: string) => `${label} 不能為空`,
  unknownKeys: (group: string, keys: string, declared: string) => `設定組 ${group} 沒有宣告 ${keys}；可寫入的鍵：${declared}`,
  didYouMean: (key: string, path: string) => `${key}（是否指 ${path}）`,
};
