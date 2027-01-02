import type { coreGroupEn, validationEn } from './strings.ts';

export const coreGroupText: Partial<typeof coreGroupEn> = {
  title: 'Raggruppamento eventi, ragionamento e log',
  description: '',
  language: {
    title: 'Lingua',
    description: 'Lingua predefinita della WebUI; anche i World scelgono in base a essa il testo letto dal modello. La lingua scelta in un browser lì ha la precedenza.',
  },
  displayName: {
    title: 'Nome visualizzato',
    description: 'Usato per il titolo della WebUI e come nome del mittente nei messaggi del bot. La WebUI si aggiorna subito, un World in esecuzione dopo il riavvio.',
  },
  quietGap: {
    title: 'Finestra di quiete',
    description: "Consegna quando passa questo tempo dall'ultimo evento. Raggiunto il limite di durata o di dimensione, la consegna è anticipata.",
  },
  minBatchAge: {
    title: 'Età minima del batch',
    description: 'Attendi almeno questo tempo dal primo evento. I limiti di durata e di dimensione hanno la precedenza.',
  },
  maxBatchAge: {
    title: 'Età massima del batch',
    description: 'Attendi al massimo questo tempo dal primo evento.',
  },
  maxBatchSize: {
    title: 'Dimensione massima del batch',
    suffix: 'elementi',
    description: 'Consegna quando eventi esterni e candidati raggiungono questo numero. Non contano quelli con testo generato in seguito né quelli che accompagnano soltanto un batch.',
  },
  cancelRetryWaitOnProviderSwitch: {
    title: "Termina l'attesa del nuovo tentativo al cambio di provider",
    description: 'Se attivo, cambiando provider, una richiesta in attesa di un nuovo tentativo passa subito al nuovo. Una richiesta in fase di generazione non viene toccata.',
  },
  logFile: {
    title: 'Soglia file di log',
    description: 'Le voci sotto questo livello non vengono scritte in data/runs/<run>/log.jsonl.',
  },
  logStdout: {
    title: 'Soglia di stampa del log',
    description: 'Le voci sotto questo livello non vengono stampate sullo standard output.',
  },
  logAreas: {
    title: 'Soglie file per area',
    description: '`area=livello` separati da virgole, ad esempio `core.loop=trace,console=warn`. `.*` è supportato. Si applica la corrispondenza più lunga. Le aree senza corrispondenza usano la soglia predefinita.',
  },
};
export const validationText: Partial<typeof validationEn> = {
  notNumber: (label: string) => `${label} deve essere un numero`,
  below: (label: string, min: number) => `${label} non può essere minore di ${min}`,
  above: (label: string, max: number) => `${label} non può essere maggiore di ${max}`,
  notInEnum: (label: string, options: string) => `${label} deve essere uno tra ${options}`,
  tooMany: (label: string, max: number) => `${label}: scegline al massimo ${max}`,
  needsPair: (label: string) => `${label} richiede due numeri`,
  first: (label: string) => `${label} (primo valore)`,
  second: (label: string) => `${label} (secondo valore)`,
  pairOrder: (label: string) => `${label}: il primo valore non può superare il secondo`,
  empty: (label: string) => `${label}: il valore non può essere vuoto`,
  unknownKeys: (group: string, keys: string, declared: string) => `Il gruppo di impostazioni ${group} non dichiara ${keys}; chiavi scrivibili: ${declared}`,
  didYouMean: (key: string, path: string) => `${key} (forse intendevi ${path}?)`,
};
