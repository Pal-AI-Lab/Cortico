import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  notJson: (status: number, snippet: string) => `Antwort ist kein gültiges JSON (HTTP ${status}): ${snippet}`,
  thisComputer: 'diesem Computer',
  unnamedDevice: 'Unbenanntes Gerät',
};
