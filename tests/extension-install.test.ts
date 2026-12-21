import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ExtensionManager, loadExtensions } from '../src/extensions.ts';
import { EXTENSION_API_VERSIONS, parseExtensionManifest } from '../src/extensions/manifest.ts';
import { text } from '../src/extensions/strings.ts';
import { extensionRuntimeState } from '../src/bot.ts';
import { loadDeployment } from '../src/deploy.ts';
import { CORE_DEFAULTS } from '../src/core/config.ts';
import { WorldAssembly, worldDefaults, type WorldSection } from '../src/world.ts';
import type { WorldHost } from '../src/core/types.ts';
import { nullLogger } from '../src/core/util.ts';
import { WebUiAssets } from '../src/web/webui-pages.ts';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'extension-install-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

interface Published {
  version: string;
  /** package.json 的 cortico 块。 */
  cortico: Record<string, unknown>;
  /** 包里的文件,相对路径 → 内容;入口是 index.js。 */
  files: Record<string, string>;
  /** 给了就把 node_modules/<包> 链到这个目录(本机目录安装),不写文件。 */
  linkTo?: string;
}

const worldEntry = (id: string, label = id) =>
  `export default {id:'${id}',label:'${label}',defaults:()=>({enabled:false,port:3210,host:'localhost'}),create:()=>({id:'${id}',envPromptVars:()=>({}),tools:()=>[],start:async()=>{},stop:async()=>{}})};`;
const world = (id: string, version = '1.0.0', label = id): Published =>
  ({ version, cortico: { kind: 'world', api: EXTENSION_API_VERSIONS.world }, files: { 'index.js': worldEntry(id, label) } });

/**
 * 一份部署、它的装配和扩展管理。`pnpm add|remove` 换成按 `registry` 改写 extensions/ 的假实现,目录布局照 pnpm:
 * 文件写在 `node_modules/.pnpm/<包>@<版本>/node_modules/<包>`,`node_modules/<包>` 是指向它的链接,换版本即换真实目录。
 * `boot` 里的包在装配之前就在磁盘上。
 */
async function setup(opts: { boot?: Record<string, Published>; declares?: string[]; config?: Record<string, unknown> } = {}) {
  const dir = join(root, 'extensions');
  const registry = new Map<string, Published>();
  const dependencies: Record<string, string> = {};
  const manifestOf = (name: string, pkg: Published) =>
    JSON.stringify({ name, version: pkg.version, type: 'module', main: './index.js', cortico: pkg.cortico });
  const add = (name: string) => {
    const pkg = registry.get(name)!;
    const stored = pkg.linkTo ?? join(dir, 'node_modules', '.pnpm', `${name}@${pkg.version}`, 'node_modules', name);
    if (!pkg.linkTo) {
      for (const [file, content] of Object.entries({ 'package.json': manifestOf(name, pkg), ...pkg.files })) {
        mkdirSync(join(stored, file, '..'), { recursive: true });
        writeFileSync(join(stored, file), content);
      }
    }
    rmSync(join(dir, 'node_modules', name), { recursive: true, force: true });
    symlinkSync(stored, join(dir, 'node_modules', name), 'junction');
    dependencies[name] = pkg.version;
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, dependencies }));
  };
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, dependencies }));
  for (const [name, pkg] of Object.entries(opts.boot ?? {})) { registry.set(name, pkg); add(name); }
  writeFileSync(join(root, 'config.json'), JSON.stringify(opts.config ?? {}));

  const booted = await loadExtensions(root);
  const declares = opts.declares ?? [];
  const loaded = loadDeployment({ defaults: () => ({ ...structuredClone(CORE_DEFAULTS), worlds: worldDefaults(booted.worlds, declares) }) }, root, root);
  const assembly = new WorldAssembly(loaded, booted.worlds, declares);
  assembly.bind({
    mount: async (mod) => { await mod.start({} as WorldHost); assembly.mounted.push(mod); },
    unmount: async (id) => {
      const i = assembly.mounted.findIndex((mod) => mod.id === id);
      await assembly.mounted[i].stop(); assembly.mounted.splice(i, 1);
    },
  });
  const manager = new ExtensionManager(root, booted, {
    decorate: extensionRuntimeState(assembly, () => true, () => false),
    removeWorld: (id, remove) => assembly.removeDefinition(id, remove),
    addWorld: (definition, language) => assembly.addDefinition(definition, language),
    takenWorldIds: () => assembly.definitions.map((definition) => definition.id),
    run: async (args) => {
      const name = args[1].replace(/(?<=.)@.*$/, '');
      if (args[0] === 'add') add(name);
      if (args[0] === 'remove') {
        rmSync(join(dir, 'node_modules', name), { recursive: true });
        delete dependencies[name];
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, dependencies }));
      }
      return { code: 0, output: args[0] };
    },
  });
  return {
    assembly, manager, loaded, dir,
    publish: (name: string, pkg: Published) => { registry.set(name, pkg); },
    listed: (name: string) => manager.list('en').extensions.find((item) => item.name === name),
    section: (id: string) => (loaded.config as unknown as { worlds: Record<string, WorldSection> }).worlds[id],
    saved: () => JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')) as { worlds?: Record<string, Record<string, unknown>> },
  };
}

it('registers a World package installed after startup: listed inactive, config filled from its defaults, panel served, activation works', async () => {
  const { assembly, manager, publish, listed, section, dir } = await setup({ config: { worlds: { fresh: { port: 4321 } } } });
  const assets = new WebUiAssets(join(root, 'no-dist'), nullLogger(), () => manager.webUiAssets());
  publish('fresh-world', {
    ...world('fresh'),
    cortico: { kind: 'world', api: EXTENSION_API_VERSIONS.world, webUiClient: 'dist/webui.js' },
    files: { 'index.js': worldEntry('fresh'), 'dist/webui.js': 'export const mount = () => {};' },
  });

  const result = await manager.install({ name: 'fresh-world' }, 'en');

  expect(result.restartRequired).toBe(false);
  expect(result.output).toContain(text('en').installedLoaded('fresh-world', 'fresh'));
  expect(listed('fresh-world')).toMatchObject({ state: 'loaded', loaded: true, worldId: 'fresh', enabled: false, webUi: 'served' });
  expect(assembly.slot('fresh').mounted).toBe(false);
  expect(section('fresh')).toEqual({ enabled: false, port: 4321, host: 'localhost' });
  expect(assets.forPage('world:fresh')?.js).toContain('webui.js');
  expect(JSON.parse(readFileSync(join(dir, 'world-owners.json'), 'utf8'))).toEqual({ fresh: 'fresh-world' });

  await assembly.activate('fresh');
  expect(assembly.mounted.map((mod) => mod.id)).toEqual(['fresh']);
  expect(listed('fresh-world')).toMatchObject({ state: 'loaded', enabled: true });
});

it('activates a World the bot declares as soon as its package is installed', async () => {
  const { assembly, manager, publish, saved } = await setup({ declares: ['fresh'] });
  expect(assembly.missing.map((entry) => entry.id)).toEqual(['fresh']);
  publish('fresh-world', world('fresh'));

  await manager.install({ name: 'fresh-world' });

  expect(assembly.missing).toEqual([]);
  expect(assembly.slot('fresh')).toMatchObject({ declared: true, mounted: true });
  expect(assembly.mounted.map((mod) => mod.id)).toEqual(['fresh']);
  expect(saved().worlds?.fresh.enabled).toBe(true);
});

it('keeps an update to a loaded package pending restart and leaves the loaded definition in place', async () => {
  const { assembly, manager, publish, listed } = await setup({ boot: { 'fixture-world': world('fixture', '1.0.0', 'Old') } });
  publish('fixture-world', world('fixture', '1.1.0', 'New'));

  const result = await manager.install({ name: 'fixture-world', version: '1.1.0' }, 'en');

  expect(result.restartRequired).toBe(true);
  expect(result.output).toContain(text('en').installed('fixture-world@1.1.0'));
  expect(listed('fixture-world')).toMatchObject({ state: 'pending-restart', loaded: true, version: '1.0.0', installedVersion: '1.1.0' });
  expect(assembly.definitions.map((definition) => definition.label)).toEqual(['Old']);
});

it.each(['1.0.0', '2.0.0'])('keeps a package uninstalled in this process pending restart when %s is installed again', async (version) => {
  const { assembly, manager, publish, listed } = await setup();
  publish('fresh-world', world('fresh'));
  await manager.install({ name: 'fresh-world' });
  await manager.uninstall('fresh-world');
  expect(assembly.definitions).toEqual([]);
  publish('fresh-world', world('fresh', version, 'Reinstalled'));

  const result = await manager.install({ name: 'fresh-world' });

  expect(result.restartRequired).toBe(true);
  expect(listed('fresh-world')).toMatchObject({ state: 'pending-restart', enabled: false });
  expect(assembly.definitions).toEqual([]);
  expect(assembly.instances()).toEqual([]);
});

it('lets another package take the id of a World uninstalled in this process', async () => {
  const { assembly, manager, publish, listed } = await setup({ boot: { 'fixture-world': world('fixture', '1.0.0', 'Old') } });
  await manager.uninstall('fixture-world');
  publish('successor-world', world('fixture', '1.0.0', 'Successor'));

  const result = await manager.install({ name: 'successor-world' });

  expect(result.restartRequired).toBe(false);
  expect(listed('successor-world')).toMatchObject({ state: 'loaded', worldId: 'fixture' });
  expect(assembly.definitions.map((definition) => definition.label)).toEqual(['Successor']);
  await assembly.activate('fixture');
  expect(assembly.mounted.map((mod) => mod.id)).toEqual(['fixture']);
});

it('keeps a package directory this process imported pending restart when it returns under another package name', async () => {
  const source = join(root, 'local-source');
  const writeSource = (name: string) => {
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: './index.js', cortico: { kind: 'world', api: EXTENSION_API_VERSIONS.world } }));
    writeFileSync(join(source, 'index.js'), worldEntry('local'));
  };
  writeSource('first-name');
  const { assembly, manager, publish, listed } = await setup({ boot: { 'first-name': { ...world('local'), linkTo: source } } });
  await manager.uninstall('first-name');
  writeSource('second-name');
  publish('second-name', { ...world('local'), linkTo: source });

  const result = await manager.install({ name: 'second-name' });

  expect(result.restartRequired).toBe(true);
  expect(listed('second-name')).toMatchObject({ state: 'pending-restart', loaded: false });
  expect(assembly.definitions).toEqual([]);
});

it('leaves a newly installed provider package unimported and pending restart', async () => {
  const { manager, publish, listed } = await setup();
  publish('fresh-provider', {
    version: '1.0.0',
    cortico: { kind: 'provider', api: EXTENSION_API_VERSIONS.provider },
    files: { 'index.js': 'globalThis.__freshProviderImported = true; export default {};' },
  });

  const result = await manager.install({ name: 'fresh-provider' });

  expect(result.restartRequired).toBe(true);
  expect(listed('fresh-provider')).toMatchObject({ state: 'pending-restart', kind: 'provider', loaded: false });
  expect((globalThis as Record<string, unknown>).__freshProviderImported).toBeUndefined();
});

it('refuses a World installed after startup for the reasons startup gives: id taken, contract version, import error', async () => {
  const { assembly, manager, publish, listed } = await setup({ boot: { 'fixture-world': world('fixture') } });
  const outdated = { kind: 'world', api: EXTENSION_API_VERSIONS.world - 2 };
  publish('same-id', world('fixture'));
  publish('old-contract', { ...world('outdated'), cortico: outdated });
  publish('broken-entry', { ...world('broken'), files: { 'index.js': 'throw new Error("entry exploded");' } });

  const clash = await manager.install({ name: 'same-id' }, 'en');
  await manager.install({ name: 'old-contract' }, 'en');
  await manager.install({ name: 'broken-entry' }, 'en');

  expect(clash.restartRequired).toBe(true);
  expect(clash.output).toContain(text('en').installedNotLoaded('same-id', text('en').worldIdTaken('fixture')));
  expect(listed('same-id')).toMatchObject({ state: 'failed', loaded: false, reason: text('en').worldIdTaken('fixture') });
  const manifest = parseExtensionManifest({ name: 'old-contract', version: '1.0.0', type: 'module', cortico: outdated }, 'en');
  expect(listed('old-contract')).toMatchObject({ state: 'failed', reason: manifest.ok ? '' : manifest.reasons.join(' ') });
  expect(listed('broken-entry')).toMatchObject({ state: 'failed', reason: text('en').importFailed('entry exploded') });
  expect(assembly.definitions.map((definition) => definition.id)).toEqual(['fixture']);
});
