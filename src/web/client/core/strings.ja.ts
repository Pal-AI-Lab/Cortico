import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  notJson: (status: number, snippet: string) => `レスポンスが有効な JSON ではありません（HTTP ${status}）：${snippet}`,
  thisComputer: 'このコンピューター',
  unnamedDevice: '名前のないデバイス',
};
