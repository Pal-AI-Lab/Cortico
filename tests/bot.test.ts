/**
 * 扩展页里随框架提供的条目:World 取装配里不来自扩展的定义,provider 取模块表里不来自扩展的那些;
 * 运行状态(enabled / hidden)由 extensionRuntimeState 补上。
 * 启动:一个 World 的 start() 抛错不影响 bot 与其余 World 启动;运行中读不出它的 tools() 时只卸载它。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builtinExtensions, createBot, deriveWorldFacts, deriveWorldInfo, extensionRuntimeState } from '../src/bot.ts';
import { CORE_DEFAULTS, type LoadedConfig } from '../src/core/config.ts';
import { loadDeployment } from '../src/deploy.ts';
import { WorldAssembly, worldDefaults, type WorldDefinition, type WorldSection } from '../src/world.ts';
import { providerModules } from '../src/providers/registry.ts';
import { repoRoot } from '../src/paths.ts';
import type { CoreConfig, World, WorldHost, WorldLifecycleEvent } from '../src/core/types.ts';
import type { Language } from '../src/core/language.ts';
import { CONSOLE } from '../src/worlds/console/definition.ts';
import { text as consoleText } from '../src/worlds/console/strings.ts';
import { FakeLLM, makeCfg, makeFakePersona, makeTool } from './core/helpers.ts';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'bot-builtins-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function probe(id: string, create?: () => World): WorldDefinition<WorldSection> {
  return {
    id,
    label: `${id} probe`,
    defaults: () => ({ enabled: false }),
    create: create ?? (() => ({ id, envPromptVars: () => ({}), tools: () => [], start: async () => {}, stop: async () => {} })),
  };
}

it('assembled Worlds not supplied by an extension are listed: enabled when mounted, hidden when the agent cannot see them, failed with their reason', () => {
  const [running, parked, broken] = ['running', 'parked', 'broken'];
  const fromExtension = probe('from-extension');
  const defs = [probe(running), probe(parked), probe(broken, () => { throw new Error('probe construction failed'); }), fromExtension];
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ worlds: { [running]: { enabled: true } } }), 'utf8');
  const loaded = loadDeployment({ defaults: () => makeCfg({ worlds: worldDefaults(defs, []) } as never) }, dir, dir);
  const assembly = new WorldAssembly(loaded, defs, []);
  assembly.bind({ mount: async (world: World) => { await world.start({} as WorldHost); }, unmount: async () => {} });
  const set = { dir, records: [], worlds: [fromExtension], providers: [providerModules[0]], linked: new Map(), webUiAssets: [], worldOwners: {} };

  const used = providerModules[1].id;
  const decorate = extensionRuntimeState(assembly, (id) => id !== running, (id) => id === used);
  const entries = builtinExtensions(assembly, set, 'en').map((entry) => decorate(entry, 'en'));
  const worlds = entries.filter((entry) => entry.kind === 'world');
  expect(worlds.map((entry) => [entry.worldId, entry.state, entry.enabled, entry.hidden ?? false])).toEqual([
    [running, 'loaded', true, true], [parked, 'loaded', false, false], [broken, 'failed', false, false],
  ]);
  expect(worlds.find((entry) => entry.worldId === broken)?.reason).toContain('probe construction failed');
  const providers = entries.filter((entry) => entry.kind === 'provider');
  expect(providers.map((entry) => entry.worldId)).toEqual(providerModules.slice(1).map((module) => module.id));
  expect(providers.map((entry) => entry.enabled)).toEqual(providers.map((entry) => entry.worldId === used));
  const version = (JSON.parse(readFileSync(join(repoRoot(), 'package.json'), 'utf8')) as { version: string }).version;
  for (const entry of entries) expect(entry).toMatchObject({ builtin: true, version, location: repoRoot(), name: `builtin:${entry.kind}:${entry.worldId}` });
});

it('World names follow the request language: the console World, a definition whose label getter changed after assembly, and the same World loaded from an extension', () => {
  let current = 'name at startup';
  const live: WorldDefinition<WorldSection> = { ...probe('live'), get label() { return current; } };
  const defs = [CONSOLE as unknown as WorldDefinition<WorldSection>, live];
  const loaded = loadDeployment({ defaults: () => makeCfg({ worlds: worldDefaults(defs, []) } as never) }, dir, dir);
  const assembly = new WorldAssembly(loaded, defs, []);
  current = 'name now';
  const set = { dir, records: [], worlds: [], providers: [], linked: new Map(), webUiAssets: [], worldOwners: {} };
  const labels = (language: Language) => Object.fromEntries(builtinExtensions(assembly, set, language)
    .filter((entry) => entry.kind === 'world').map((entry) => [entry.worldId, entry.label]));
  expect(labels('en')).toEqual({ console: consoleText('en').moduleLabel, live: 'name now' });
  expect(labels('pt-BR').console).toBe(consoleText('pt-BR').moduleLabel);
  const installed = { name: 'cortico-world-live', spec: '^1.0.0', version: '1.0.0', kind: 'world' as const, worldId: 'live', label: 'name at startup', webUiClient: false, loaded: true, state: 'loaded' as const };
  expect(extensionRuntimeState(assembly, () => true, () => false)(installed, 'en').label).toBe('name now');
});

it('removed entries are never enabled', () => {
  const loaded = loadDeployment({ defaults: () => makeCfg() }, dir, dir);
  const decorate = extensionRuntimeState(new WorldAssembly(loaded, [], []), () => true, () => false);
  const removed = { name: 'gone', spec: '^1.0.0', version: '1.0.0', kind: 'provider' as const, webUiClient: false, loaded: true, state: 'removed' as const };
  expect(decorate(removed, 'en').enabled).toBe(false);
});

it('a failed package does not inherit another World’s running state, while a loaded bot update stays in use', () => {
  const definitions = [probe('taken')];
  const loaded = loadDeployment({ defaults: () => makeCfg({ worlds: worldDefaults(definitions, ['taken']) } as never) }, dir, dir);
  const decorate = extensionRuntimeState(new WorldAssembly(loaded, definitions, []), () => true, () => false);
  const failed = { name: 'fixture-world', worldId: 'taken', kind: 'world' as const, spec: '*', version: '1', loaded: false, webUiClient: false, state: 'failed' as const };
  expect(decorate(failed, 'en').enabled).toBe(false);
  expect(decorate({ ...failed, kind: 'bot', loaded: true, state: 'pending-restart' }, 'en').enabled).toBe(true);
});

it('a provider is in use only while a configured endpoint uses its module', () => {
  const loaded = loadDeployment({ defaults: () => makeCfg() }, dir, dir);
  const configured = new Set(['used']);
  const decorate = extensionRuntimeState(new WorldAssembly(loaded, [], []), () => true, id => configured.has(id));
  const item = { name: 'fixture-provider', worldId: 'used', kind: 'provider' as const, spec: '*', version: '1', loaded: true, webUiClient: false, state: 'loaded' as const };
  expect(decorate(item, 'en').enabled).toBe(true);
  configured.clear();
  expect(decorate(item, 'en').enabled).toBe(false);
});

it('an unreadable environment template does not hide the other Worlds or change running state', async () => {
  const definitions = [probe('broken', () => ({ id: 'broken', envPromptVars: () => { throw new Error('Environment file missing'); }, tools: () => [], start: async () => {}, stop: async () => {} })), probe('healthy')];
  const loaded = loadDeployment({ defaults: () => makeCfg({ worlds: worldDefaults(definitions, ['broken', 'healthy']) } as never) }, dir, dir);
  const assembly = new WorldAssembly(loaded, definitions, []);
  const core = { worldVisibility: () => ({ visibility: {}, driftedWorlds: [] }) };
  const info = await deriveWorldInfo(core, assembly, { deploymentDir: dir, packageDir: dir }, 'en');
  expect(info.find(world => world.id === 'broken')).toMatchObject({ status: 'active', envPrompt: '', envPromptError: 'Environment file missing' });
  expect(info.find(world => world.id === 'healthy')).toMatchObject({ status: 'active', envPrompt: '' });
  expect(assembly.mounted).toHaveLength(2);
});

it('removing an inactive World withdraws its config options and runtime entry', async () => {
  const world = { ...probe('fixture'), configOptions: () => [{ value: 'fixture-value', label: 'Fixture value' }] };
  const loaded = loadDeployment({ defaults: () => makeCfg({ worlds: worldDefaults([world], []) } as never) }, dir, dir);
  const app = createBot(loaded, {
    id: 'fixture-bot', defaults: () => loaded.config, worlds: [world],
    build: () => ({ persona: makeFakePersona([]), llm: new FakeLLM() }),
  });
  try {
    const port = await app.webApp!.start(0);
    const options = async () => (await fetch(`http://127.0.0.1:${port}/api/config/options/fixture`)).json();
    expect(await options()).toEqual({ options: [{ value: 'fixture-value', label: 'Fixture value' }] });
    await app.assembly.removeDefinition('fixture', async () => 'removed');
    expect(await options()).toEqual({ options: [] });
    expect(deriveWorldFacts(app.core, app.assembly, 'en')).toEqual([]);
  } finally { await app.stop(); }
});

it('a World whose start() throws at boot is left inactive with its reason and the Persona hears start-failed; the bot and the other Worlds start, enabled stays, a later activation clears the reason', async () => {
  let boom = true;
  const lifecycle: WorldLifecycleEvent[] = [];
  const bad = probe('bad', () => ({
    id: 'bad', envPromptVars: () => ({}), tools: () => [],
    start: async () => { if (boom) throw new Error('port 7797 in use'); }, stop: async () => {},
  }));
  const goodInstance = { id: 'good', envPromptVars: () => ({}), tools: () => [], started: 0, start: async () => { goodInstance.started++; }, stop: async () => {} };
  const good = probe('good', () => goodInstance);
  const worlds = { bad: { enabled: true }, good: { enabled: true } };
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ worlds }), 'utf8');
  const config = { ...CORE_DEFAULTS, worlds } as unknown as CoreConfig;
  const loaded: LoadedConfig<CoreConfig> = { config, secret: () => '', rootDir: dir, memoryDir: join(dir, 'memory'), dataDir: join(dir, 'data') };
  const app = createBot(loaded, {
    id: 'probe-bot',
    defaults: () => config,
    worlds: [bad, good],
    build: (_loaded, mounted) => {
      const persona = makeFakePersona([], { worlds: mounted });
      persona.onWorldLifecycle = (event) => { lifecycle.push(event); };
      return { persona, llm: new FakeLLM(), webUi: { enabled: false } };
    },
  });
  try {
    await app.start();
    expect(goodInstance.started).toBe(1);
    expect(lifecycle).toEqual([{ kind: 'start-failed', id: 'bad', label: 'bad probe', reason: 'port 7797 in use' }]);
    expect(app.assembly.mounted.map((world) => world.id)).toEqual(['good']);
    expect(deriveWorldFacts(app.core, app.assembly, 'en').find((facts) => facts.id === 'bad'))
      .toMatchObject({ status: 'inactive', reason: 'Start failed: port 7797 in use' });
    expect((JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as { worlds: typeof worlds }).worlds.bad.enabled).toBe(true);

    boom = false;
    await app.assembly.activate('bad', 'en');
    expect(app.assembly.mounted.map((world) => world.id)).toEqual(['good', 'bad']);
    expect(deriveWorldFacts(app.core, app.assembly, 'en').find((facts) => facts.id === 'bad')).toMatchObject({ status: 'active' });
    expect(lifecycle.map((event) => event.kind)).toEqual(['start-failed', 'mounted']);
  } finally {
    await app.stop();
  }
});

it('a running World whose tools() throws when the prefix is rebuilt goes back to inactive with its reason and the Persona hears failed once (a throwing hook does not stop the rebuild); enabled stays and it can be activated again', async () => {
  let broken = false;
  const lifecycle: WorldLifecycleEvent[] = [];
  const bad = probe('bad', () => ({
    id: 'bad', envPromptVars: () => ({}),
    tools: () => { if (broken) throw new Error('catalog not loaded'); return []; },
    start: async () => {}, stop: async () => {},
  }));
  const worlds = { bad: { enabled: true }, good: { enabled: true } };
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ worlds }), 'utf8');
  const config = { ...CORE_DEFAULTS, worlds } as unknown as CoreConfig;
  const loaded: LoadedConfig<CoreConfig> = { config, secret: () => '', rootDir: dir, memoryDir: join(dir, 'memory'), dataDir: join(dir, 'data') };
  const app = createBot(loaded, {
    id: 'probe-bot',
    defaults: () => config,
    worlds: [bad, probe('good')],
    build: (_loaded, mounted) => {
      const persona = makeFakePersona([], { worlds: mounted });
      // Persona 的钩子抛错只记 warn,不打断这次前缀重建
      persona.onWorldLifecycle = (event) => { lifecycle.push(event); if (event.kind === 'failed') throw new Error('hook failed'); };
      return { persona, llm: new FakeLLM(), webUi: { enabled: false } };
    },
  });
  try {
    await app.start();
    await vi.waitFor(() => expect(app.core.session.records.length).toBeGreaterThan(0));
    broken = true;
    await app.core.loop.reloadSystemPrefix();

    expect(lifecycle).toEqual([{ kind: 'failed', id: 'bad', label: 'bad probe', reason: 'tools(): catalog not loaded' }]);
    expect(app.assembly.mounted.map((world) => world.id)).toEqual(['good']);
    expect(deriveWorldFacts(app.core, app.assembly, 'en').find((facts) => facts.id === 'bad'))
      .toMatchObject({ status: 'inactive', reason: 'Read failed: tools(): catalog not loaded' });
    expect((JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as { worlds: typeof worlds }).worlds.bad.enabled).toBe(true);

    broken = false;
    await app.assembly.activate('bad', 'en');
    expect(app.assembly.mounted.map((world) => world.id)).toEqual(['good', 'bad']);
    expect(lifecycle.map((event) => event.kind)).toEqual(['failed', 'mounted']);
  } finally {
    await app.stop();
  }
});

it.each([
  ['activate', 'envPromptVars'], ['activate', 'tools'],
  ['restart', 'envPromptVars'], ['restart', 'tools'],
] as const)('%s rejects a World whose %s fails; activate rolls back enabled and a retry mounts a new instance', async (operation, member) => {
  let broken = false;
  class ReadProbe implements World {
    readonly id = 'bad';
    started = false;
    stopped = false;
    envPromptVars() {
      if (broken && member === 'envPromptVars') throw new Error('read unavailable');
      return {};
    }
    tools() {
      if (broken && this.started && member === 'tools') throw new Error('read unavailable');
      return [makeTool('bad_act', 'ok')];
    }
    async start() { this.started = true; }
    async stop() { this.stopped = true; }
  }
  const instances: ReadProbe[] = [];
  const lifecycle: WorldLifecycleEvent[] = [];
  const bad = probe('bad', () => {
    const instance = new ReadProbe();
    instances.push(instance);
    return instance;
  });
  const worlds = { bad: { enabled: operation === 'restart' }, good: { enabled: true } };
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ worlds }), 'utf8');
  const config = { ...CORE_DEFAULTS, worlds } as unknown as CoreConfig;
  const loaded: LoadedConfig<CoreConfig> = { config, secret: () => '', rootDir: dir, memoryDir: join(dir, 'memory'), dataDir: join(dir, 'data') };
  const app = createBot(loaded, {
    id: 'probe-bot', defaults: () => config, worlds: [bad, probe('good')],
    build: (_loaded, mounted) => {
      const persona = makeFakePersona([], { worlds: mounted, silent: true });
      persona.onWorldLifecycle = event => { lifecycle.push(event); };
      return { persona, llm: new FakeLLM(), webUi: { enabled: false } };
    },
  });
  try {
    await app.start();
    await vi.waitFor(() => expect(app.core.session.records.length).toBeGreaterThan(0));
    // 重启先停止旧实例；新实例在 start 后读取失败。
    if (operation === 'restart') {
      const first = instances[0];
      first.stop = async () => { first.stopped = true; broken = true; };
    } else {
      broken = true;
    }
    const attempt = app.assembly[operation]('bad', 'en');
    await expect(attempt).rejects.toThrow(`Read failed: ${member}(): read unavailable`);
    expect(app.assembly.slot('bad').mounted).toBe(false);
    expect(app.assembly.mounted.map(world => world.id)).toEqual(['good']);
    expect(deriveWorldFacts(app.core, app.assembly, 'en').find(facts => facts.id === 'bad'))
      .toMatchObject({ status: 'inactive', reason: `Read failed: ${member}(): read unavailable` });
    expect(lifecycle.map(event => event.kind)).toEqual(['failed']);
    expect((JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as { worlds: typeof worlds }).worlds.bad.enabled).toBe(operation === 'restart');

    const failed = instances.at(-2)!;
    broken = false;
    await app.assembly.activate('bad', 'en');
    expect(failed.stopped).toBe(true);
    expect(app.assembly.slot('bad').instance).not.toBe(failed);
    expect(app.assembly.mounted).toContain(app.assembly.slot('bad').instance);
    expect(app.assembly.slot('bad').failure).toBeUndefined();
    expect(app.core.loop.getToolSchemas().map(tool => tool.name)).toContain('bad_act');
    expect(lifecycle.map(event => event.kind)).toEqual(['failed', 'mounted']);
    await app.assembly.deactivate('bad', 'en');
    expect(app.assembly.slot('bad').mounted).toBe(false);
  } finally {
    await app.stop();
  }
});
