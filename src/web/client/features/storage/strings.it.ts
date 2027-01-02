import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  sectionDisk: 'Salvato su disco',
  sectionMemory: 'Solo in memoria (cancellato al riavvio)',
  nukeAll: 'Cancella tutti i dati',
  clear: 'Cancella',
  dangerTitle: (label: string) => `Pericoloso: ${label}`,
  dangerBody: (note: string) => `${note}\n\nCancellare in modo irreversibile?`,
  clearTitle: (label: string) => `Cancellare «${label}»?`,
  cleared: 'Cancellato',
  clearFailed: (err: string) => 'Cancellazione non riuscita: ' + err,
  nukeBody: "Cancella tutto ciò che è elencato sotto, compresi i dati di altre pagine. L'operazione non può essere annullata.",
  partialFailed: (keys: string) => 'Non riuscito in parte: ' + keys,
  nukedAll: (count: number) => `Tutto cancellato (${count} ${count === 1 ? 'elemento' : 'elementi'})`,
  nukeFailed: (err: string) => 'Cancellazione non riuscita: ' + err,
  noList: '(Il server non ha montato alcun elenco di archiviazione)',
  empty: 'Questa pagina non ha elementi di archiviazione',
  loadFailed: (err: string) => "Caricamento dell'elenco di archiviazione non riuscito: " + err,
  loading: 'Caricamento…',
};
