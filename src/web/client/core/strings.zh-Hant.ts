import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  notJson: (status: number, snippet: string) => `回應不是有效的 JSON（HTTP ${status}）：${snippet}`,
  thisComputer: '這台電腦',
  unnamedDevice: '未命名的裝置',
};
