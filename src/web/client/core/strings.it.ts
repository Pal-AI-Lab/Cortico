import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  notJson: (status: number, snippet: string) => `La risposta non è JSON valido (HTTP ${status}): ${snippet}`,
  thisComputer: 'questo computer',
  unnamedDevice: 'Dispositivo senza nome',
};
