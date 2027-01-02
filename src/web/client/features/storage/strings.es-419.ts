import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  sectionDisk: 'Guardado en disco',
  sectionMemory: 'Solo en memoria (se borra al reiniciar)',
  nukeAll: 'Borrar todos los datos',
  clear: 'Borrar',
  dangerTitle: (label: string) => `Peligroso: ${label}`,
  dangerBody: (note: string) => `${note}\n\n¿Borrar de forma irreversible?`,
  clearTitle: (label: string) => `¿Borrar “${label}”?`,
  cleared: 'Borrado',
  clearFailed: (err: string) => 'Error al borrar: ' + err,
  nukeBody: 'Borra todo lo que aparece abajo, incluidos los datos de otras páginas. No se puede deshacer.',
  partialFailed: (keys: string) => 'Falló en parte: ' + keys,
  nukedAll: (count: number) => `Todo borrado (${count} ${count === 1 ? 'elemento' : 'elementos'})`,
  nukeFailed: (err: string) => 'Error al borrar: ' + err,
  noList: '(El servidor no tiene montada una lista de almacenamiento)',
  empty: 'Esta página no tiene elementos de almacenamiento',
  loadFailed: (err: string) => 'No se pudo cargar la lista de almacenamiento: ' + err,
  loading: 'Cargando…',
};
