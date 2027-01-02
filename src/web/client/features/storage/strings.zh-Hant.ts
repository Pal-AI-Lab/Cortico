import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  sectionDisk: '儲存在磁碟上',
  sectionMemory: '只在記憶體裡（重新啟動後清空）',
  nukeAll: '清空全部資料',
  clear: '清除',
  dangerTitle: (label: string) => `危險操作：${label}`,
  dangerBody: (note: string) => `${note}\n\n確定不可復原地清除？`,
  clearTitle: (label: string) => `清除「${label}」？`,
  cleared: '已清除',
  clearFailed: (err: string) => '清除失敗：' + err,
  nukeBody: '清空下面列出的全部資料，包括其他頁的。此操作無法復原。',
  partialFailed: (keys: string) => '部分失敗：' + keys,
  nukedAll: (count: number) => `已全部清空（${count} 項）`,
  nukeFailed: (err: string) => '清空失敗：' + err,
  noList: '（伺服器端未掛載儲存清單）',
  empty: '這一頁沒有儲存項目',
  loadFailed: (err: string) => '儲存清單載入失敗：' + err,
  loading: '載入中…',
};
