import type { ExtensionView } from '../extensions/index.ts';
import type { WorldView } from './index.ts';

export interface WorldLibraryItem {
  key: string;
  label: string;
  world?: WorldView;
  extension?: ExtensionView;
}

/** Installed since the process started and not loaded: it waits in its own group. */
export function needsRestart(item: WorldLibraryItem): boolean {
  return item.extension?.state === 'pending-restart' && !updatePending(item);
}

/** A new version installed over one the process loaded: the loaded one goes on as it was until the process restarts. */
export function updatePending(item: WorldLibraryItem): boolean {
  return item.extension?.state === 'pending-restart' && item.extension.loaded && !!item.world;
}

export function extensionForWorld(id: string, extensions: readonly ExtensionView[]): ExtensionView | undefined {
  return extensions.find(item => (item.kind === 'world' || !item.kind) && item.worldId === id);
}

/** Pending downloads lead the list; every other item retains the server's assembly order. An uninstalled package is not in it. */
export function worldLibrary(worlds: readonly WorldView[], extensions: readonly ExtensionView[], recent: readonly string[] = []): WorldLibraryItem[] {
  const available = extensions.filter(item => item.kind === 'world' || !item.kind);
  const used = new Set<string>();
  const items: WorldLibraryItem[] = worlds.flatMap(world => {
    const extension = extensionForWorld(world.id, available);
    // The World list may have been read before the package was uninstalled.
    if (extension?.state === 'removed') return [];
    if (extension) used.add(extension.name);
    return [{ key: extension?.name ?? `world:${world.id}`, label: world.label || extension?.metadata?.displayName || world.id, world, extension }];
  });
  for (const extension of available) if (extension.state !== 'removed' && !used.has(extension.name)) {
    items.push({ key: extension.name, label: extension.metadata?.displayName || extension.label || extension.worldId || extension.name, extension });
  }
  const rank = (item: WorldLibraryItem) => {
    if (!needsRestart(item)) return recent.length + 1;
    const index = recent.indexOf(item.key);
    return index < 0 ? recent.length : index;
  };
  return items.sort((a, b) => rank(a) - rank(b));
}
