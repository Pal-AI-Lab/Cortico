import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  protocolMismatch: (server: string, page: string) =>
    `WebUI-Protokollversion stimmt nicht überein: Server ${server}, diese Seite ${page}.`
    + ' Erzwinge ein Neuladen der Seite.',
  pageFailed: (pageId: string) => `„${pageId}“ konnte nicht geöffnet werden`,
  noPage: (pageId: string) => `WebUI-Seite nicht gefunden: „${pageId}“`,
  noPageHint: "Prüfe die Seitenadresse und ob das Modul aktiviert ist.",
  noPanels: (label: string) => `„${label}“ deklariert keine Panels.`,
  noSuchPanel: (label: string, wanted: string) => `„${label}“ hat kein Panel „${wanted}“`,
  provides: (list: string) => 'Verfügbare Panels: ' + list,
  panelFailed: (title: string) => `Panel „${title}“ konnte nicht geladen werden`,
  configEmpty: 'Konfigurationsgruppen nicht verfügbar.',
  backToWorlds: "Zurück zu den World-Erweiterungen",
  notInstalled: 'Nicht verfügbar',
  notActivated: 'nicht aktiviert',
  hidden: 'verborgen',
  reloadPrefix: 'Präfix neu laden',
  undeclaredTools: (names: string) => `Nicht in describe deklarierte Tools: ${names}`,
  undeclaredEvents: (names: string) => `Nicht in describe deklarierte Ereignisse: ${names}`,
  open: 'Öffnen',
  configTab: 'Konfiguration',
  promptsTab: 'Prompt-Vorlagen',
  storageTab: 'Daten löschen',
  toolsTab: 'Tool-Tabelle',
  memoryTitle: 'Gedächtnis',
  personaTitle: 'Persona',
  reloadTitle: 'Präfix neu laden?',
  reloadBody: 'Liest den System-Prompt neu ein und ersetzt damit das Präfix der aktuellen Session. Bestehende Gesprächsnachrichten bleiben erhalten.',
  prefixReloaded: 'Präfix neu geladen',
  noBundle: (pageId: string) =>
    `Panel-Bundle für „${pageId}“ fehlt. Bei Seiten aus dem Repository stoppe zuerst den Bot und führe dann pnpm build:web aus;`
    + ' bei Paketen unter extensions/ baue im Paketverzeichnis und starte den Prozess neu.',
  badBundleUrl: (pageId: string) => `Panel-Bundle-URL von „${pageId}“ ist ungültig; Laden abgelehnt`,
  bundleLoadFailed: (pageId: string, err: string) => `Panel-Bundle von „${pageId}“ konnte nicht geladen werden: ${err}`,
  badDefaultExport: (pageId: string) => `Panel-Bundle von „${pageId}“ hat keinen gültigen default-Export; erwartet { panels: { … } }`,
  none: '(keine)',
  noSuchBundlePanel: (pageId: string, panelId: string, known: string) =>
    `Panel-Bundle von „${pageId}“ enthält kein Panel „${panelId}“. Verfügbare Panels: ${known}`,
  badPanelImpl: (pageId: string, panelId: string) =>
    `Dem Panel „${panelId}“ von „${pageId}“ fehlt die mount-Methode`,
  noBuiltinPanel: (name: string) =>
    `Integriertes Panel „${name}“ nicht gefunden.`,
};
