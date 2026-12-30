import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  notJson: (status: number, snippet: string) => `Ответ не является корректным JSON (HTTP ${status}): ${snippet}`,
  thisComputer: 'этом компьютере',
  unnamedDevice: 'Устройство без имени',
};
