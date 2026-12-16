/**
 * 读事件库和附件的异步入口。宿主给了 `storeAsync`、`blobAsync` 就用它们,没给时包一层同步成员。
 * 本体可能跑在引擎子进程里的 World 经这两个函数读,两种宿主下写法相同。
 */
import type { AsyncEventStoreReader, WorldHost } from './types.ts';

export function asyncStoreOf(host: WorldHost): AsyncEventStoreReader {
  if (host.storeAsync) return host.storeAsync;
  const { store } = host;
  return {
    get: async (cursor) => store.get(cursor),
    latestCursor: async () => store.latestCursor(),
    range: async (q) => store.range(q),
    around: async (cursor, before, after) => store.around(cursor, before, after),
    grep: async (q) => store.grep(q),
  };
}

export function asyncBlobOf(host: WorldHost): NonNullable<WorldHost['blobAsync']> {
  return host.blobAsync?.bind(host) ?? (async (handle) => host.blob(handle));
}
