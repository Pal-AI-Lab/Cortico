import type { en } from './strings.ts';

export const fr: Partial<typeof en> = {
  memory: 'Mémoire',
  cognitionTitle: 'Réflexion en arrière-plan',
  cognitionDesc: 'Permet aux World de demander une réflexion en arrière-plan et d’en recevoir le résultat. Une demande à la fois, sans interrompre le premier plan. Le coût et la consommation vont à la session « Réflexion en arrière-plan ».',
  cognitionEnabled: 'Autoriser les World à demander une réflexion',
  cognitionEnabledDesc: 'Si activé, un World peut demander au bot de réfléchir (par exemple à un plan Minecraft) avec le modèle principal, 8 tours d’outils et 15 minutes au plus. Si désactivé, les World ne voient pas cette possibilité et emploient leur propre solution. Effet immédiat.',
  dreamSession: 'Rêve (rangement après la passation)',
  cognitionSession: 'Réflexion en arrière-plan (demandée par un World)',
};
