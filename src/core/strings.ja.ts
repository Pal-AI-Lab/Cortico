import type { coreGroupEn, validationEn } from './strings.ts';

export const coreGroupText: Partial<typeof coreGroupEn> = {
  title: 'イベントのバッチ化、推論、ログ',
  description: '',
  language: {
    title: '言語',
    description: 'WebUI の既定の言語です。World がモデルに渡す文章もこれに従います。ブラウザーで選んだ言語があれば、そのブラウザーではそちらを使います。',
  },
  displayName: {
    title: '表示名',
    description: 'WebUI のタイトルと、ボットが送るメッセージの送信者名に使います。WebUI はすぐに、実行中の World は再起動後に更新されます。',
  },
  quietGap: {
    title: '静止ウィンドウ',
    description: '最後のイベントが届いてから、この時間だけ待って配信します。時間または件数の上限に達すると早まります。',
  },
  minBatchAge: {
    title: '最短バッチ時間',
    description: '最初のイベントが届いてから少なくともこの時間待ちます。時間と件数の上限が優先されます。',
  },
  maxBatchAge: {
    title: '最長バッチ時間',
    description: '最初のイベントが届いてから、最長でこの時間だけ待ちます。',
  },
  maxBatchSize: {
    title: '1 バッチの上限',
    suffix: '件',
    description: '外部イベントと候補がこの件数に達するとすぐに配信します。本文を後から生成するものと、バッチに相乗りするだけのものは数えません。',
  },
  cancelRetryWaitOnProviderSwitch: {
    title: 'プロバイダー切り替え時にリトライ待機を終了',
    description: 'オンにすると、プロバイダーを切り替えたとき、リトライ待機中のリクエストはすぐに新しいプロバイダーを使います。生成中のリクエストには影響しません。',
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
    description: '`領域=レベル` をカンマで区切ります（例：`core.loop=trace,console=warn`）。`.*` も使えます。最も長く一致したものが有効になり、一致しない領域は既定のしきい値を使います。',
  },
};

export const validationText: Partial<typeof validationEn> = {
  notNumber: (label: string) => `${label} は数値である必要があります`,
  below: (label: string, min: number) => `${label} は ${min} 未満にできません`,
  above: (label: string, max: number) => `${label} は ${max} より大きくできません`,
  notInEnum: (label: string, options: string) => `${label} は ${options} のいずれかである必要があります`,
  tooMany: (label: string, max: number) => `${label} は最大 ${max} 個まで選べます`,
  needsPair: (label: string) => `${label} には 2 つの数値が必要です`,
  first: (label: string) => `${label}（1 つ目）`,
  second: (label: string) => `${label}（2 つ目）`,
  pairOrder: (label: string) => `${label}：1 つ目の値は 2 つ目の値より大きくできません`,
  empty: (label: string) => `${label} は空にできません`,
  unknownKeys: (group: string, keys: string, declared: string) => `設定グループ ${group} は ${keys} を宣言していません。書き込めるキー：${declared}`,
  didYouMean: (key: string, path: string) => `${key}（${path} のことですか？）`,
};
