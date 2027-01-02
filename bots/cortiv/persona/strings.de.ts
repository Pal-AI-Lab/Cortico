import type { en } from './strings.ts';

export const de: Partial<typeof en> = {
  memory: 'Gedächtnis',
  cognitionTitle: 'Nachdenken im Hintergrund',
  cognitionDesc: 'Lässt Worlds im Hintergrund nachdenken und das Ergebnis erhalten. Es läuft immer nur eine Anfrage, der Vordergrund arbeitet weiter. Kosten und Nutzung zählen zur session „Nachdenken im Hintergrund“.',
  cognitionEnabled: 'Worlds dürfen um Nachdenken bitten',
  cognitionEnabledDesc: 'Eingeschaltet kann eine World den Bot etwas durchdenken lassen (etwa einen Minecraft-Bauplan), mit dem Hauptmodell, höchstens 8 Werkzeugrunden und 15 Minuten insgesamt. Ausgeschaltet sehen die Worlds diese Fähigkeit nicht und nutzen ihren eigenen Ersatz. Wirkt sofort.',
  dreamSession: 'Traum (Aufräumen nach der Übergabe)',
  cognitionSession: 'Nachdenken im Hintergrund (von einer World erbeten)',
};
