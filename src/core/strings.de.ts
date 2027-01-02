import type { coreGroupEn, validationEn } from './strings.ts';

export const coreGroupText: Partial<typeof coreGroupEn> = {
  title: 'Ereignis-Batching, Denkprozess und Protokollierung',
  description: '',
  language: {
    title: 'Sprache',
    description: 'Standardsprache der WebUI; auch der Text, den das Modell von Worlds liest, richtet sich danach. Eine im Browser gewählte Sprache hat dort Vorrang.',
  },
  displayName: {
    title: 'Anzeigename',
    description: 'Wird als WebUI-Titel und als Absendername der Nachrichten des Bots verwendet. Die WebUI übernimmt ihn sofort, eine laufende World nach ihrem Neustart.',
  },
  quietGap: {
    title: 'Ruhefenster',
    description: 'So lange nach dem letzten Ereignis warten und dann ausliefern. Das Zeit- oder Größenlimit löst die Auslieferung früher aus.',
  },
  minBatchAge: {
    title: 'Mindestalter des Batches',
    description: 'Nach dem ersten Ereignis mindestens so lange warten. Zeit- und Größenlimit haben Vorrang.',
  },
  maxBatchAge: {
    title: 'Höchstalter des Batches',
    description: 'Nach dem ersten Ereignis höchstens so lange warten.',
  },
  maxBatchSize: {
    title: 'Batch-Größenlimit',
    suffix: 'Einträge',
    description: 'Ausliefern, sobald externe Ereignisse und Kandidaten diese Anzahl erreichen. Einträge, deren Text später erzeugt wird oder die nur mit einem Batch mitlaufen, zählen nicht.',
  },
  cancelRetryWaitOnProviderSwitch: {
    title: 'Wartezeit vor erneutem Versuch beim Anbieterwechsel beenden',
    description: 'Eingeschaltet nutzt eine Anfrage, die auf einen erneuten Versuch wartet, nach einem Anbieterwechsel sofort den neuen Anbieter. Eine Anfrage, die gerade generiert, bleibt unberührt.',
  },
  logFile: {
    title: 'Schwelle für Logdatei',
    description: 'Einträge unter dieser Stufe werden nicht in data/runs/<run>/log.jsonl geschrieben.',
  },
  logStdout: {
    title: 'Schwelle für Log-Ausgabe',
    description: 'Einträge unter dieser Stufe werden nicht auf der Standardausgabe ausgegeben.',
  },
  logAreas: {
    title: 'Dateischwellen je Bereich',
    description: 'Kommagetrennt `Bereich=Stufe`, etwa `core.loop=trace,console=warn`. `.*` wird unterstützt. Der längste Treffer gilt. Bereiche ohne Treffer nutzen die Standardschwelle.',
  },
};
export const validationText: Partial<typeof validationEn> = {
  notNumber: (label: string) => `${label} muss eine Zahl sein`,
  below: (label: string, min: number) => `${label} darf nicht kleiner als ${min} sein`,
  above: (label: string, max: number) => `${label} darf nicht größer als ${max} sein`,
  notInEnum: (label: string, options: string) => `${label} muss einer der Werte ${options} sein`,
  tooMany: (label: string, max: number) => `${label}: höchstens ${max} auswählbar`,
  needsPair: (label: string) => `${label} braucht zwei Zahlen`,
  first: (label: string) => `${label} (erster Wert)`,
  second: (label: string) => `${label} (zweiter Wert)`,
  pairOrder: (label: string) => `${label}: Der erste Wert darf den zweiten nicht übersteigen`,
  empty: (label: string) => `${label} darf nicht leer sein`,
  unknownKeys: (group: string, keys: string, declared: string) => `Die Einstellungsgruppe ${group} deklariert ${keys} nicht; schreibbare Schlüssel: ${declared}`,
  didYouMean: (key: string, path: string) => `${key} (meinten Sie ${path}?)`,
};
