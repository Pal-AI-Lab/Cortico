import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  notJson: (status: number, snippet: string) => `A resposta não é um JSON válido (HTTP ${status}): ${snippet}`,
  thisComputer: 'este computador',
  unnamedDevice: 'Dispositivo sem nome',
};
