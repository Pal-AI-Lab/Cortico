import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  httpStatus: (status: number, snippet: string) => `HTTP ${status}: ${snippet}`,
  notJson: (status: number, snippet: string) => `La respuesta no es JSON válido (HTTP ${status}): ${snippet}`,
  thisComputer: 'esta computadora',
  unnamedDevice: 'Dispositivo sin nombre',
};
