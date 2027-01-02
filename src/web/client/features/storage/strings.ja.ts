import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  sectionDisk: 'ディスクに保存',
  sectionMemory: 'メモリのみ（再起動すると消去）',
  nukeAll: 'すべてのデータを消去',
  clear: '消去',
  dangerTitle: (label: string) => `危険な操作：${label}`,
  dangerBody: (note: string) => `${note}\n\n元に戻せません。消去しますか？`,
  clearTitle: (label: string) => `「${label}」を消去しますか？`,
  cleared: '消去しました',
  clearFailed: (err: string) => '消去に失敗しました：' + err,
  nukeBody: 'ほかのページのものも含め、下の一覧にあるデータをすべて消去します。この操作は元に戻せません。',
  partialFailed: (keys: string) => '一部失敗：' + keys,
  nukedAll: (count: number) => `すべて消去しました（${count} 項目）`,
  nukeFailed: (err: string) => '消去に失敗しました：' + err,
  noList: '（サーバーにストレージ一覧がマウントされていません）',
  empty: 'このページにはストレージ項目がありません',
  loadFailed: (err: string) => 'ストレージ一覧を読み込めませんでした：' + err,
  loading: '読み込み中…',
};
