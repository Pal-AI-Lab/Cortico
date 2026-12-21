/**
 * `ContextEngineProxy` 对应的子进程一侧:把 init 还原成 `WorldContext`,用同一个工厂创建 World。
 * 密钥、配置写回和重启经主进程办;目录是主进程那边的原路径。
 */
import { LANGUAGES } from '../core/language.ts';
import type { World } from '../core/types.ts';
import type { WorldContext, WorldSection } from '../world.ts';
import { runEngine } from './child.ts';
import type { ContextEngineInit } from './ipc.ts';

export function runContextEngine<S extends WorldSection>(create: (ctx: WorldContext<S>) => World): void {
  runEngine<S, ContextEngineInit<S>, World, null>({
    create: (init, services) => create({
      id: init.id,
      cfg: init.cfg,
      timezone: init.timezone,
      botName: init.botName,
      botDir: init.botDir,
      packageDir: init.packageDir,
      dataDir: init.dataDir,
      repoRoot: init.repoRoot,
      secret: (name) => services.secret(name),
      storeSecret: (name, value) => services.storeSecret(name, value),
      persist: (patch) => services.persist(patch as Record<string, unknown>),
      restart: () => services.restart(),
    }),
    state: () => null,
    statusLanguages: LANGUAGES,
  });
}
