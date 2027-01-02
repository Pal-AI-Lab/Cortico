import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  sectionDisk: 'Auf der Festplatte',
  sectionMemory: 'Nur im Arbeitsspeicher (nach Neustart leer)',
  nukeAll: 'Alle Daten löschen',
  clear: 'Leeren',
  dangerTitle: (label: string) => `Gefährlich: ${label}`,
  dangerBody: (note: string) => `${note}\n\nUnwiderruflich leeren?`,
  clearTitle: (label: string) => `„${label}“ leeren?`,
  cleared: 'Geleert',
  clearFailed: (err: string) => 'Leeren fehlgeschlagen: ' + err,
  nukeBody: 'Löscht alles unten Aufgeführte, auch Daten von anderen Seiten. Das kann nicht rückgängig gemacht werden.',
  partialFailed: (keys: string) => 'Teilweise fehlgeschlagen: ' + keys,
  nukedAll: (count: number) => `Alles geleert (${count} ${count === 1 ? 'Eintrag' : 'Einträge'})`,
  nukeFailed: (err: string) => 'Löschen fehlgeschlagen: ' + err,
  noList: '(Auf dem Server ist keine Speicherliste eingehängt)',
  empty: 'Diese Seite hat keine Speichereinträge',
  loadFailed: (err: string) => 'Speicherliste konnte nicht geladen werden: ' + err,
  loading: 'Lädt…',
};
