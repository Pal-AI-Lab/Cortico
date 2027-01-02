import type { en } from './strings.ts';

export const it: Partial<typeof en> = {
  memory: 'Memoria',
  cognitionTitle: 'Riflessione in background',
  cognitionDesc: 'Permette ai World di chiedere una riflessione in background e di riceverne il risultato. Si gestisce una richiesta alla volta e il primo piano continua. Costi e utilizzo contano nella session “Riflessione in background”.',
  cognitionEnabled: 'Permetti ai World di chiedere una riflessione',
  cognitionEnabledDesc: 'Se attivo, un World può chiedere al bot di ragionare su qualcosa (come un progetto di Minecraft) con il modello principale, fino a 8 giri di strumenti e 15 minuti in tutto. Se disattivato, i World non vedono questa funzione e usano la propria alternativa. Ha effetto subito.',
  dreamSession: 'Sogno (riordino dopo il passaggio)',
  cognitionSession: 'Riflessione in background (chiesta da un World)',
};
