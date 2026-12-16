import type { coreGroupEn, validationEn } from './strings.ts';

export const coreGroupText: Partial<typeof coreGroupEn> = {
  title: 'イベントのバッチ化、推論、ログ',
  description: '',
  displayName: {
    title: '表示名',
    description: 'WebUI のタイトルと、ボットが送るメッセージの送信者名に使います。WebUI にはすぐ反映され、マウント済みの World にはその World の再起動後に反映されます。',
  },
  quietGap: {
    title: '静止ウィンドウ',
    description: 'バッチ対象のイベントは、最後の項目が届いてからこの時間だけ待ちます。バッチの時間上限または件数上限に達すると、それより早く配信します。',
  },
  minBatchAge: {
    title: '最短バッチ時間',
    description: 'バッチ対象のイベントは、最初の項目が届いてから少なくともこの時間待ちます。バッチの時間上限と件数上限が優先されます。',
  },
  maxBatchAge: {
    title: '最長バッチ時間',
    description: '最初の項目が届いてから、バッチの待ち時間はこの時間を超えません。',
  },
  maxBatchSize: {
    title: '1 バッチの上限',
    suffix: '件',
    description: '外部イベントと候補がこの件数に達するとすぐに配信します。後から本文を生成する項目と piggyback 項目は数えません。',
  },
  keepPastThinking: {
    title: '過去の思考を保持',
    description: '有効にすると、プロバイダーは互換性のある過去の推論を送り返せます。無効にすると、リクエストに過去の推論を含めません。保存済みのセッションは変わりません。',
  },
  cancelRetryWaitOnProviderSwitch: {
    title: 'プロバイダー切り替え時にリトライ待機を終了',
    description: '有効にすると、現在のプロバイダーを切り替えたとき、リトライ待機中のモデルリクエストは待機をやめ、そのバッチが新しいプロバイダーで再リクエストします。生成中のリクエストには影響しません。',
  },
  logFile: {
    title: 'ログのファイル出力しきい値',
    description: 'このレベル未満の記録は data/runs/<run>/log.jsonl に書き込みません。',
  },
  logStdout: {
    title: 'ログの表示しきい値',
    description: 'このレベル未満の記録は標準出力に出力しません。',
  },
  logAreas: {
    title: '領域ごとのファイル出力しきい値の上書き',
    description: 'カンマ区切りの `領域=レベル` で指定します（例：`core.loop=trace,console=warn`）。`.*` に対応しています。最も長く一致したプレフィックスが優先され、一致しない領域は既定のしきい値を使います。',
  },
};

export const validationText: Partial<typeof validationEn> = {
  notNumber: (label: string) => `${label} は数値である必要があります`,
  below: (label: string, min: number) => `${label} は ${min} 未満にできません`,
  above: (label: string, max: number) => `${label} は ${max} より大きくできません`,
  notInEnum: (label: string, options: string) => `${label} は ${options} のいずれかである必要があります`,
  needsPair: (label: string) => `${label} には 2 つの数値が必要です`,
  first: (label: string) => `${label}（1 つ目）`,
  second: (label: string) => `${label}（2 つ目）`,
  pairOrder: (label: string) => `${label}：1 つ目の値は 2 つ目の値より大きくできません`,
  empty: (label: string) => `${label} は空にできません`,
  unknownKeys: (group: string, keys: string, declared: string) => `設定グループ ${group} は ${keys} を宣言していません。書き込めるキー：${declared}`,
  didYouMean: (key: string, path: string) => `${key}（${path} のことですか？）`,
};
