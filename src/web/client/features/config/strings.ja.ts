import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  loading: '読み込み中…',
  optionCurrent: '（現在）',
  ownerPersona: 'Persona',
  chooseFile: 'ファイルを選択',
  chooseDirectory: 'ディレクトリを選択',
  recommendedDir: (dir: string) => `推奨ディレクトリ：${dir}`,
  download: 'ダウンロード',
  on: 'オン',
  autoSaves: '変更は自動で保存されます。',
  saved: '保存しました。',
  worldRestartPending: '一部の変更は World の再起動後に反映されます。',
  leaveBlank: '空欄のまま',
  saving: '保存中…',
  unsaved: '● 未保存',
  saveFailed: (err: string) => '失敗：' + err,
  emptyDefault: 'このページには設定項目がありません。',
  noSchema: '設定項目が提供されていません。',
  restartWorld: 'World の再起動後に反映',
  restartProcess: '再起動後に反映',
  loadFailed: (err: string) => '設定項目を読み込めませんでした：' + err,
};
