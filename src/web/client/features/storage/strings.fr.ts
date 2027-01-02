import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  sectionDisk: 'Sur le disque',
  sectionMemory: 'En mémoire seulement (effacé au redémarrage)',
  nukeAll: 'Effacer toutes les données',
  clear: 'Effacer',
  dangerTitle: (label: string) => `Dangereux : ${label}`,
  dangerBody: (note: string) => `${note}\n\nEffacer de façon irréversible ?`,
  clearTitle: (label: string) => `Effacer « ${label} » ?`,
  cleared: 'Effacé',
  clearFailed: (err: string) => "Échec de l'effacement : " + err,
  nukeBody: "Efface tout ce qui est listé ci-dessous, y compris les données d'autres pages. Cette action est irréversible.",
  partialFailed: (keys: string) => 'Échec partiel : ' + keys,
  nukedAll: (count: number) => `Tout effacé (${count} élément${count > 1 ? 's' : ''})`,
  nukeFailed: (err: string) => "Échec de l'effacement : " + err,
  noList: "(Le serveur n'a monté aucune liste de stockage)",
  empty: "Cette page n'a aucun élément de stockage",
  loadFailed: (err: string) => 'Échec du chargement de la liste de stockage : ' + err,
  loading: 'Chargement…',
};
