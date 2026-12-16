import type { coreGroupEn, validationEn } from './strings.ts';

export const coreGroupText: Partial<typeof coreGroupEn> = {
  title: 'Regroupement des événements, raisonnement et journalisation',
  description: '',
  displayName: {
    title: 'Nom affiché',
    description: "Utilisé pour le titre de la WebUI et comme nom d'expéditeur des messages envoyés par le bot. La WebUI l'applique immédiatement ; un World monté le fait au redémarrage de ce World.",
  },
  quietGap: {
    title: 'Fenêtre de calme',
    description: "Attendre ce délai après l'arrivée du dernier élément regroupé ; les limites de durée et de taille du lot peuvent déclencher une livraison plus tôt.",
  },
  minBatchAge: {
    title: 'Âge minimal du lot',
    description: "Attendre au moins ce délai après l'arrivée du premier élément regroupé ; les limites de durée et de taille du lot sont prioritaires.",
  },
  maxBatchAge: {
    title: 'Âge maximal du lot',
    description: 'Limiter le délai de regroupement à cette durée à partir du premier élément.',
  },
  maxBatchSize: {
    title: 'Taille maximale du lot',
    suffix: 'éléments',
    description: 'Livrer lorsque les événements externes et les candidats atteignent ce nombre ; les éléments à rendu différé et piggyback ne sont pas comptés.',
  },
  keepPastThinking: {
    title: 'Conserver le raisonnement passé',
    description: "Autoriser le fournisseur à renvoyer le raisonnement passé compatible. Désactivé, les requêtes omettent le raisonnement passé. Les sessions enregistrées ne changent pas.",
  },
  cancelRetryWaitOnProviderSwitch: {
    title: "Mettre fin à l'attente de nouvel essai au changement de fournisseur",
    description: "Activé, changer de fournisseur actif met fin à l'attente d'une requête de modèle en attente de nouvel essai, et le lot relance sa requête via le nouveau fournisseur. Une requête en cours de génération n'est pas affectée.",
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
    description: "`zone=niveau` séparés par des virgules, par exemple `core.loop=trace,console=warn` ; `.*` est pris en charge. Le préfixe correspondant le plus long s'applique. Les zones sans correspondance utilisent le seuil par défaut.",
  },
};
export const validationText: Partial<typeof validationEn> = {
  notNumber: (label: string) => `${label} doit être un nombre`,
  below: (label: string, min: number) => `${label} ne peut pas être en dessous de ${min}`,
  above: (label: string, max: number) => `${label} ne peut pas dépasser ${max}`,
  notInEnum: (label: string, options: string) => `${label} doit être l'une des valeurs ${options}`,
  needsPair: (label: string) => `${label} nécessite deux nombres`,
  first: (label: string) => `${label} (1re valeur)`,
  second: (label: string) => `${label} (2e valeur)`,
  pairOrder: (label: string) => `${label} : la première valeur ne peut pas dépasser la seconde`,
  empty: (label: string) => `${label} ne peut pas être vide`,
  unknownKeys: (group: string, keys: string, declared: string) => `Le groupe de réglages ${group} ne déclare pas ${keys} ; clés modifiables : ${declared}`,
  didYouMean: (key: string, path: string) => `${key} (vouliez-vous dire ${path} ?)`,
};
