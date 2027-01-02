import type { coreGroupEn, validationEn } from './strings.ts';

export const coreGroupText: Partial<typeof coreGroupEn> = {
  title: 'Regroupement des événements, raisonnement et journalisation',
  description: '',
  language: {
    title: 'Langue',
    description: 'Langue par défaut de la WebUI ; les World choisissent aussi d\'après elle le texte lu par le modèle. Une langue choisie dans un navigateur y est prioritaire.',
  },
  displayName: {
    title: 'Nom affiché',
    description: "Utilisé pour le titre de la WebUI et comme nom d'expéditeur des messages du bot. La WebUI se met à jour immédiatement, un World en cours d'exécution après son redémarrage.",
  },
  quietGap: {
    title: 'Fenêtre de calme',
    description: 'Livrer après ce délai une fois le dernier événement arrivé. La limite de durée ou de taille avance la livraison.',
  },
  minBatchAge: {
    title: 'Âge minimal du lot',
    description: "Attendre au moins ce délai après l'arrivée du premier événement. Les limites de durée et de taille sont prioritaires.",
  },
  maxBatchAge: {
    title: 'Âge maximal du lot',
    description: "Attendre au plus ce délai après l'arrivée du premier événement.",
  },
  maxBatchSize: {
    title: 'Taille maximale du lot',
    suffix: 'éléments',
    description: 'Livrer dès que les événements externes et les candidats atteignent ce nombre. Ceux dont le texte est généré plus tard ou qui ne font qu’accompagner un lot ne comptent pas.',
  },
  cancelRetryWaitOnProviderSwitch: {
    title: "Mettre fin à l'attente de nouvel essai au changement de fournisseur",
    description: "Activé, changer de fournisseur fait passer immédiatement une requête en attente de nouvel essai au nouveau fournisseur. Une requête en cours de génération n'est pas affectée.",
  },
  logFile: {
    title: 'Seuil du fichier journal',
    description: "Les entrées sous ce niveau ne sont pas écrites dans data/runs/<run>/log.jsonl.",
  },
  logStdout: {
    title: "Seuil d'affichage du journal",
    description: "Les entrées sous ce niveau ne sont pas écrites sur la sortie standard.",
  },
  logAreas: {
    title: 'Seuils fichier par zone',
    description: "`zone=niveau` séparés par des virgules, par exemple `core.loop=trace,console=warn`. `.*` est pris en charge. La correspondance la plus longue s'applique. Les zones sans correspondance utilisent le seuil par défaut.",
  },
};
export const validationText: Partial<typeof validationEn> = {
  notNumber: (label: string) => `${label} doit être un nombre`,
  below: (label: string, min: number) => `${label} ne peut pas être en dessous de ${min}`,
  above: (label: string, max: number) => `${label} ne peut pas dépasser ${max}`,
  notInEnum: (label: string, options: string) => `${label} doit être l'une des valeurs ${options}`,
  tooMany: (label: string, max: number) => `${label} : ${max} choix au maximum`,
  needsPair: (label: string) => `${label} nécessite deux nombres`,
  first: (label: string) => `${label} (1re valeur)`,
  second: (label: string) => `${label} (2e valeur)`,
  pairOrder: (label: string) => `${label} : la première valeur ne peut pas dépasser la seconde`,
  empty: (label: string) => `${label} ne peut pas être vide`,
  unknownKeys: (group: string, keys: string, declared: string) => `Le groupe de réglages ${group} ne déclare pas ${keys} ; clés modifiables : ${declared}`,
  didYouMean: (key: string, path: string) => `${key} (vouliez-vous dire ${path} ?)`,
};
