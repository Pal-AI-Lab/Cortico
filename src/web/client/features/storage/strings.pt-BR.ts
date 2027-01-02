import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  sectionDisk: 'Salvo no disco',
  sectionMemory: 'Só na memória (limpo ao reiniciar)',
  nukeAll: 'Limpar todos os dados',
  clear: 'Limpar',
  dangerTitle: (label: string) => `Perigoso: ${label}`,
  dangerBody: (note: string) => `${note}\n\nLimpar de forma irreversível?`,
  clearTitle: (label: string) => `Limpar “${label}”?`,
  cleared: 'Limpo',
  clearFailed: (err: string) => 'Falha ao limpar: ' + err,
  nukeBody: 'Limpa tudo o que está listado abaixo, incluindo dados de outras páginas. Não é possível desfazer.',
  partialFailed: (keys: string) => 'Falha parcial: ' + keys,
  nukedAll: (count: number) => `Tudo limpo (${count} ${count === 1 ? 'item' : 'itens'})`,
  nukeFailed: (err: string) => 'Falha ao limpar: ' + err,
  noList: '(O servidor não tem uma lista de armazenamento montada)',
  empty: 'Esta página não tem itens de armazenamento',
  loadFailed: (err: string) => 'Falha ao carregar a lista de armazenamento: ' + err,
  loading: 'Carregando…',
};
