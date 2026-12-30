import type { en } from './strings.ts';

export const ja: Partial<typeof en> = {
  memory: '記憶',
  cognitionTitle: 'バックグラウンドでの思考',
  cognitionDesc: 'World が裏での思考を依頼し、結果を受け取れるようにします。同時に扱うのは 1 件で、前面はそのまま動きます。費用と使用量は「バックグラウンドでの思考」の session に記録されます。',
  cognitionEnabled: 'World からの思考の依頼を許可',
  cognitionEnabledDesc: 'オンにすると、World はボットに考えごと（Minecraft の設計図など）を頼めます。主モデルを使い、ツールは最大 8 ラウンド、全体で 15 分までです。オフにすると World からこの機能は見えず、それぞれの代わりの方法を使います。すぐに反映されます。',
  dreamSession: '夢（引き継ぎ後の整理）',
  cognitionSession: 'バックグラウンドでの思考（World の依頼）',
};
