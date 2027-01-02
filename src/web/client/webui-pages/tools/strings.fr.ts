import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  ioGroup: (name: string | undefined) => `Outils World : ${name}`,
  groupCore: 'Actions natives : core',
  groupPersona: 'Outils mémoire / fichiers : Persona',
  noDescription: "(aucune description d'outil)",
  paramCount: (n: number) => `${n} paramètre${n > 1 ? 's' : ''}`,
  paramHeadPath: 'Chemin',
  paramHeadType: 'Type',
  paramHeadConstraint: 'Contrainte',
  paramHeadDesc: 'Description',
  required: 'Requis',
  optional: 'Facultatif',
  noParams: 'Cet outil ne déclare aucun paramètre',
  copySchema: 'Copier le schéma',
  fullSchema: 'Schéma JSON complet',
  toolsTitle: "Bibliothèque d'outils",
  toolCount: (n: number) => `${n} outil${n > 1 ? 's' : ''}`,
  toolTokens: (n: string) => `${n} tokens estimés`,
  toolsFilter: "Filtrer par nom ou description d'outil…",
  toolsEmpty: 'La table des outils est vide ; elle apparaît ici dès le démarrage de la boucle principale',
  loadFailed: (msg: string) => `Endpoint de la table des outils indisponible : ${msg}`,
};
