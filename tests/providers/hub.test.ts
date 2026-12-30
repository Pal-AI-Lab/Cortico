import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { LLMProviderEntry } from '../../src/core/types.ts';
import { makeCfg, makeTmpDir } from '../core/helpers.ts';
import { nullLogger } from '../../src/core/util.ts';
import { ProviderRegistry, providerModule, providerModules, registerProviderModules, removeProviderModule } from '../../src/providers/registry.ts';
import { ProviderSettings } from '../../src/providers/webui/settings.ts';
import { ProviderHub } from '../../src/providers/webui/hub.ts';
import { acquireInstanceLock } from '../../src/core/instance-lock.ts';
import { validateProviderName } from '../../src/providers/name.ts';
import { FixtureStream } from '../core/fixture-protocol.ts';
import { PROBE_MAX_OUTPUT_TOKENS } from '../../src/providers/webui/types.ts';
import { text } from '../../src/providers/webui/strings.ts';

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach(fn => fn()));
function fixture() {
  const temp = makeTmpDir(); cleanups.push(temp.cleanup);
  const root = join(temp.dir, 'providers');
  mkdirSync(root);
  const file = join(temp.dir, 'config.json');
  writeFileSync(file, '{}');
  const cfg = makeCfg({ providers: {}, activeProvider: '' });
  const registry = new ProviderRegistry(() => cfg.providers, { stateRoot: root, readBlob: () => null, keepThinking: () => true, log: nullLogger() });
  const settings = new ProviderSettings(cfg, registry, file, root);
  const hub = new ProviderHub(cfg, registry, settings, file, root);
  return { hub, cfg, root, file, temp, registry, settings };
}
const entry = { kind: 'openai-responses-compat', baseUrl: 'https://model.test', spec: { model: 'test-model', thinking: false } };

describe('the stored key goes only to the origin it was saved for', () => {
  const moved = { ...entry, baseUrl: 'https://other.test' };
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const authorization = () => {
    const sent: Array<string | null> = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers).get('authorization'));
      return new Response(JSON.stringify({ data: [{ id: 'listed-model' }] }), { status: 200 });
    });
    return sent;
  };

  it('a save to another origin needs a new key or moveSecret; another path on the same origin does not', () => {
    const { hub, root } = fixture();
    let saved = hub.save(null, { name: 'Alpha', entry, secretValue: 'first-key' }, 'en');
    const save = (address: string, key: { secretValue?: string; moveSecret?: boolean } = {}) =>
      (saved = hub.save('Alpha', { name: 'Alpha', entry: { ...saved.entry, baseUrl: address }, expectedRevision: saved.revision, ...key }, 'en'));
    save('https://model.test/v2');
    expect(() => save('https://other.test')).toThrow(expect.objectContaining({ status: 409, message: text('en').keyForOtherAddress }));
    expect(() => save('https://model.test:8443')).toThrow(text('en').keyForOtherAddress);
    expect(hub.detail('Alpha', 'en').entry.baseUrl).toBe('https://model.test/v2');
    expect(save('https://other.test', { moveSecret: true }).secretConfigured).toBe('file');
    save('https://third.test', { secretValue: 'third-key' });
    expect(readFileSync(join(root, 'Alpha', '.env'), 'utf8')).toBe(`${saved.entry.secret}=third-key\n`);
  });

  it('a copy on another origin does not take the source\'s key over', () => {
    const { hub, root } = fixture();
    const source = hub.save(null, { name: 'Source', entry, secretValue: 'source-key' }, 'en');
    const copy = { name: 'Copy', entry: { ...source.entry, baseUrl: moved.baseUrl }, copyFrom: { name: source.name, revision: source.revision } };
    expect(() => hub.save(null, copy, 'en')).toThrow(text('en').keyForOtherAddress);
    expect(existsSync(join(root, 'Copy'))).toBe(false);
    hub.save(null, { ...copy, moveSecret: true }, 'en');
    expect(readFileSync(join(root, 'Copy', '.env'), 'utf8')).toContain('source-key');
  });

  it('an unsaved address is listed, and probed by a panel, without the stored key', async () => {
    const { hub } = fixture();
    const saved = hub.save(null, { name: 'Alpha', entry, secretValue: 'first-key' }, 'en');
    const draft = { ...saved.entry, baseUrl: moved.baseUrl, spec: { model: 'test-model', thinking: true } };
    const sent = authorization();
    await expect(hub.action('Alpha', 'models', 'en', { entry: draft })).rejects.toMatchObject({ status: 409 });
    await expect(hub.preview('Alpha', draft, 'reasoning', 'detect', [{ name: 'Alpha' }], 'en')).rejects.toMatchObject({ status: 409 });
    expect(sent).toEqual([]);
    await hub.action('Alpha', 'models', 'en', { entry: draft, secretValue: 'typed-key' });
    await hub.action('Alpha', 'models', 'en', { entry: draft, moveSecret: true });
    expect(sent).toEqual(['Bearer typed-key', 'Bearer first-key']);
    await hub.preview('Alpha', draft, 'reasoning', 'detect', [{ name: 'Alpha' }], 'en', { secretValue: 'typed-key' }).catch(() => {});
    expect(new Set(sent.slice(2))).toEqual(new Set(['Bearer typed-key']));
  });

  it('settings saved outside the editor are refused and keep the key; a .invalid address receives nothing', () => {
    const { hub, settings, cfg } = fixture();
    const saved = hub.save(null, { name: 'Alpha', entry, secretValue: 'first-key' }, 'en');
    expect(() => settings.save('Alpha', { ...saved.entry, baseUrl: moved.baseUrl }, 'en')).toThrow(text('en').keyForOtherAddress);
    expect(() => settings.setConfig(`llm.${entry.kind}.Alpha.connection`, { 'providers.Alpha.baseUrl': moved.baseUrl }, 'en')).toThrow(text('en').keyForOtherAddress);
    expect(cfg.providers.Alpha.baseUrl).toBe(entry.baseUrl);
    settings.save('Alpha', { ...saved.entry, baseUrl: 'https://plan.invalid' }, 'en');
    expect(hub.detail('Alpha', 'en').secretConfigured).toBe('file');
    expect(() => settings.save('Alpha', saved.entry, 'en')).toThrow(text('en').keyForOtherAddress);
  });

  it('a key from the process environment serves any address', () => {
    const { hub } = fixture();
    const saved = hub.save(null, { name: 'Alpha', entry: { ...entry, secret: 'FIXTURE_ENDPOINT_KEY' }, secretValue: 'first-key' }, 'en');
    vi.stubEnv('FIXTURE_ENDPOINT_KEY', 'env-key');
    expect(hub.save('Alpha', { name: 'Alpha', entry: { ...saved.entry, baseUrl: moved.baseUrl }, expectedRevision: saved.revision }, 'en').entry.baseUrl).toBe(moved.baseUrl);
  });
});

it('withdraws a provider before package removal, rejects stale editors, and restores registration on failure', async () => {
  const module = { ...providerModule(entry.kind), id: 'fixture-removable', title: 'Fixture' };
  registerProviderModules([module]);
  const { hub, settings, registry, cfg, root } = fixture();
  const input = { ...entry, kind: module.id };
  const source = settings.sources().find(source => source.id === `llm:${module.id}`)!;
  const page = source.contribute('en')!;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const removal = hub.removeModule(module.id, async () => { await gate; throw new Error('fixture remove failure'); });
    const rejected = expect(removal).rejects.toThrow('fixture remove failure');
    expect(hub.moduleList('en').some(module => module.id === input.kind)).toBe(false);
    expect(source.contribute('en')).toBeNull();
    expect(() => hub.save(null, { name: 'Late', entry: input }, 'en')).toThrow();
    expect(() => settings.save('Late', input, 'en')).toThrow();
    expect(() => registry.previewRegistry('Late', input).resolve('Late')).toThrow();
    await expect(page.invoke!('reasoning', 'state', [{ name: 'Late' }])).rejects.toThrow('Unknown provider module');
    expect(existsSync(join(root, 'Late'))).toBe(false);
    release(); await rejected;
    expect(source.contribute('en')).not.toBeNull();
    const saved = hub.save(null, { name: 'First', entry: input }, 'en');
    await expect(Promise.resolve().then(() => hub.removeModule(module.id, async () => 'removed'))).rejects.toMatchObject({ status: 409 });
    expect(cfg.providers.First.kind).toBe(module.id);
    await hub.delete('First', saved.revision);
    await hub.removeModule(module.id, async () => 'removed');
    expect(() => hub.save(null, { name: 'After', entry: input }, 'en')).toThrow();
    expect(providerModules).not.toContain(module);
  } finally {
    release();
    if (providerModules.includes(module)) await removeProviderModule(module.id, async () => 'cleanup');
  }
});

it('saves a connection without a model as needing setup', () => {
  const { hub, root } = fixture();
  expect(hub.list('en').providers).toEqual([]);
  hub.save(null, { name: 'Draft', entry: { ...entry, spec: { model: '', thinking: false } }, secretValue: 'test-key' }, 'en');
  expect(hub.list('en').providers[0].readiness).toEqual({ state: 'needs-setup', reason: 'Model is required.' });
  expect(() => hub.activate('Draft', 'en')).toThrow();
  hub.save(null, { name: 'Connection', entry, secretValue: 'test-key' }, 'en');
  expect(readFileSync(join(root, 'Connection', '.env'), 'utf8')).toContain('CORTICO_KEY_CONNECTION=test-key');
  expect(hub.list('en').providers.find(p => p.name === 'Connection')!.readiness.state).toBe('ready');
  expect(existsSync(join(root, 'Connection'))).toBe(true);
});
it('refuses to clear the model of an endpoint a deployment uses', () => {
  const { hub, root } = fixture();
  const saved = hub.save(null, { name: 'Connection', entry, secretValue: 'test-key' }, 'en');
  hub.activate('Connection', 'en');
  const cleared = { ...entry, spec: { model: ' ', thinking: false } };
  expect(() => hub.save('Connection', { name: 'Connection', entry: cleared, expectedRevision: saved.revision }, 'en')).toThrow('Model is required');
  expect(JSON.parse(readFileSync(join(root, 'Connection', 'config.json'), 'utf8')).spec.model).toBe(entry.spec.model);
});
it('derives a distinct default secret variable name from each endpoint name', () => {
  const { hub, root } = fixture();
  hub.save(null, { name: 'Alpha', entry, secretValue: 'alpha-key' }, 'en');
  hub.save(null, { name: 'beta-2', entry, secretValue: 'beta-key' }, 'en');
  expect(readFileSync(join(root, 'Alpha', '.env'), 'utf8')).toContain('CORTICO_KEY_ALPHA=alpha-key');
  expect(readFileSync(join(root, 'beta-2', '.env'), 'utf8')).toContain('CORTICO_KEY_BETA_2=beta-key');
});
it('rejects stale revisions, directory collisions and module changes without changing saved files', () => {
  const { hub, root } = fixture();
  const saved = hub.save(null, { name: 'Connection', entry }, 'en');
  hub.save('Connection', { ...saved, expectedRevision: saved.revision, entry: { ...entry, multimodal: true } }, 'en');
  expect(() => hub.save('Connection', { ...saved, expectedRevision: saved.revision }, 'en')).toThrow('changed');
  mkdirSync(join(root, 'Occupied'));
  expect(() => hub.save(null, { name: 'Occupied', entry }, 'en')).toThrow('exists');
  const fresh = hub.detail('Connection', 'en');
  expect(() => hub.save('Connection', { ...fresh, expectedRevision: fresh.revision, entry: { ...entry, kind: 'llamacpp' } }, 'en')).toThrow('cannot be changed');
});
it('renames historical directories and every deployment reference while retaining module-owned files', async () => {
  const { hub, cfg, root, file, temp } = fixture();
  const old = '历史.name'; mkdirSync(join(root, old));
  writeFileSync(join(root, old, 'config.json'), JSON.stringify(entry));
  writeFileSync(join(root, old, 'owned.txt'), 'retained');
  writeFileSync(file, JSON.stringify({ activeProvider: old }));
  const other = join(temp.dir, 'other'); mkdirSync(other);
  writeFileSync(join(other, 'deployment.json'), '{}');
  writeFileSync(join(other, 'config.json'), JSON.stringify({ activeProvider: old, unrelated: 7 }));
  const saved = hub.detail(old, 'en');
  hub.save(old, { ...saved, name: 'Renamed', expectedRevision: saved.revision }, 'en');
  expect(existsSync(join(root, old))).toBe(false);
  expect(readFileSync(join(root, 'Renamed', 'owned.txt'), 'utf8')).toBe('retained');
  expect(cfg.activeProvider).toBe('Renamed');
  expect(JSON.parse(readFileSync(join(other, 'config.json'), 'utf8'))).toEqual({ activeProvider: 'Renamed', unrelated: 7 });
  await expect(hub.delete('Renamed', hub.detail('Renamed', 'en').revision)).rejects.toThrow('other');
});
it('runs the module onDelete with the endpoint directory still in place, and deletes even when it fails', async () => {
  const seen: Array<[string, boolean]> = [];
  const module = { ...providerModule(entry.kind), id: 'fixture-retiring', title: 'Fixture',
    onDelete: async (name: string, _entry: unknown, stateDir: string) => { seen.push([name, existsSync(join(stateDir, 'config.json'))]); if (name === 'Second') throw new Error('offline'); } };
  const { cfg, registry, settings, file, root } = fixture();
  const hub = new ProviderHub(cfg, registry, settings, file, root, [module]);
  for (const name of ['First', 'Second']) {
    const saved = hub.save(null, { name, entry: { ...entry, kind: module.id } }, 'en');
    await hub.delete(name, saved.revision);
    expect(existsSync(join(root, name))).toBe(false);
  }
  expect(seen).toEqual([['First', true], ['Second', true]]);
});
it('default prices are the module rates that apply to the draft model', () => {
  const rates = (models: string[]) => ({ models, currency: 'USD', basis: 'marginal' as const, rules: [{ meter: 'output' as const, perMillion: 1 }], source: 'fixture' });
  const module = { ...providerModule(entry.kind), id: 'fixture-priced', title: 'Fixture', prices: () => [rates(['*']), rates(['test-model']), rates(['other-model'])] };
  const { cfg, registry, settings, file, root } = fixture();
  const hub = new ProviderHub(cfg, registry, settings, file, root, [module, providerModule(entry.kind)]);
  expect(hub.defaultPrices({ ...entry, kind: module.id }).prices).toEqual([rates(['*']), rates(['test-model'])]);
  expect(hub.defaultPrices({ ...entry, kind: module.id, spec: { model: '', thinking: false } }).prices).toEqual([rates(['*'])]);
  expect(hub.defaultPrices(entry).prices).toEqual([]);
  expect(() => hub.defaultPrices({ ...entry, kind: 'absent' })).toThrow();
});
it('missing modules remain visible and cannot be activated', () => {
  const { hub, root } = fixture();
  mkdirSync(join(root, 'Legacy'));
  writeFileSync(join(root, 'Legacy', 'config.json'), JSON.stringify({ ...entry, kind: 'removed-module' }));
  expect(hub.list('en').providers[0].readiness.state).toBe('module-missing');
  expect(() => hub.activate('Legacy', 'en')).toThrow('unavailable');
});
it.each(['../escape', 'CON', 'lpt1', 'Name ', 'name.', '中文', 'two words'])('rejects unsafe new name %s', name => {
  expect(validateProviderName(name)).not.toBeNull();
});

it('copies saved credentials only on final creation, without exposing them in detail responses', () => {
  const { hub, root } = fixture();
  const source = hub.save(null, { name: 'Source', entry, secretValue: 'test-secret' }, 'en');
  expect(JSON.stringify(source)).not.toContain('test-secret');
  expect(existsSync(join(root, 'Copy'))).toBe(false);
  hub.save(null, { name: 'Copy', entry: source.entry, copyFrom: { name: source.name, revision: source.revision } }, 'en');
  expect(readFileSync(join(root, 'Copy', '.env'), 'utf8')).toContain('test-secret');
});

it('an unsaved copy is probed with the key of its source, on the address that key was saved for only', async () => {
  const { hub } = fixture();
  const keys: Array<string | undefined> = [];
  const server = createServer((req, res) => { keys.push(req.headers.authorization); res.writeHead(401).end('{}'); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  try {
    const entry: LLMProviderEntry = { kind: 'openai-responses-compat', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, spec: { model: 'm', thinking: true } };
    const saved = hub.save(null, { name: 'Source', entry, secretValue: 'stored-key' }, 'en');
    const copyFrom = { name: 'Source', revision: saved.revision! };
    await hub.action('Copy', 'test', 'en', { entry: saved.entry, copyFrom });
    expect(keys).toEqual(['Bearer stored-key']);
    await expect(hub.action('Copy', 'test', 'en', { entry: { ...saved.entry, baseUrl: 'http://127.0.0.1:9' }, copyFrom })).rejects.toMatchObject({ status: 409 });
    expect(keys).toHaveLength(1);
  } finally { await new Promise(done => server.close(done)); }
});
it('a module panel tests with the typed key, saved or not, and leaves the stored one alone', async () => {
  const { hub, root } = fixture();
  const keys: Array<string | undefined> = [];
  const server = createServer((req, res) => { keys.push(req.headers.authorization); res.writeHead(401).end('{}'); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  try {
    const draft: LLMProviderEntry = { kind: 'openai-responses-compat', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, spec: { model: 'm', thinking: true } };
    const detect = (entry: LLMProviderEntry, secretValue?: string) => hub.preview('Connection', entry, 'reasoning', 'detect', [{ name: 'Connection' }], 'en', { secretValue });
    expect((await detect(draft, 'typed-key')).entry).toEqual(draft);
    const saved = hub.save(null, { name: 'Connection', entry: draft, secretValue: 'stored-key' }, 'en');
    await detect(saved.entry);
    await detect(saved.entry, 'typed-key');
    expect(keys).toEqual(['Bearer typed-key', 'Bearer stored-key', 'Bearer typed-key']);
    expect(readFileSync(join(root, 'Connection', '.env'), 'utf8')).toContain('stored-key');
  } finally { server.close(); }
});

it('an endpoint without a key variable keeps its .env out of a copy', () => {
  const { hub, root } = fixture();
  const source = hub.save(null, { name: 'Account', entry }, 'en');
  writeFileSync(join(root, 'Account', '.env'), 'ACCOUNT_REFRESH_TOKEN=signed-in\n');
  hub.save(null, { name: 'Copy', entry: source.entry, copyFrom: { name: source.name, revision: hub.detail('Account', 'en').revision } }, 'en');
  expect(existsSync(join(root, 'Copy', '.env'))).toBe(false);
});

it.skipIf(process.platform === 'win32')('writes a saved key readable by its owner alone', () => {
  const { hub, root } = fixture();
  hub.save(null, { name: 'Alpha', entry, secretValue: 'alpha-key' }, 'en');
  expect(statSync(join(root, 'Alpha', '.env')).mode & 0o777).toBe(0o600);
});

it('switches the current connection without replacing instances already serving requests', () => {
  const { hub, registry } = fixture();
  hub.save(null, { name: 'Alpha', entry }, 'en');
  hub.save(null, { name: 'Beta', entry: { ...entry, spec: { model: 'other-model', thinking: false } } }, 'en');
  hub.activate('Alpha', 'en');
  const instance = registry.resolve('Alpha');
  hub.activate('Beta', 'en');
  expect(registry.resolve('Alpha')).toBe(instance);
  expect(hub.current('en')).toMatchObject({ name: 'Beta', model: 'other-model', ready: true });
});

it('onActivate hears each move to another endpoint and not a repeat of the current one', () => {
  const { hub } = fixture();
  hub.save(null, { name: 'Alpha', entry }, 'en');
  hub.save(null, { name: 'Beta', entry }, 'en');
  const moves: string[] = [];
  hub.onActivate(name => moves.push(name));
  hub.activate('Alpha', 'en');
  hub.activate('Alpha', 'en');
  hub.activate('Beta', 'en');
  expect(moves).toEqual(['Alpha', 'Beta']);
});

it('a saved maxRetryAfterMs bounds the wait of requests through that endpoint', async () => {
  const { hub, registry } = fixture();
  const maxRetryAfterMs = 5000;
  expect(() => hub.save(null, { name: 'Capped', entry: { ...entry, maxRetryAfterMs: 0 } }, 'en')).toThrow('maxRetryAfterMs');
  hub.save(null, { name: 'Capped', entry: { ...entry, maxRetryAfterMs } }, 'en');
  vi.useFakeTimers();
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response('quota used up', { status: 429, headers: { 'retry-after': '3600' } }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'r', model: 'test-model', status: 'completed', output: [], usage: null })));
  vi.stubGlobal('fetch', fetcher);
  try {
    const promise = registry.bind('Capped').respond({ model: 'test-model', input: [] });
    await vi.advanceTimersByTimeAsync(maxRetryAfterMs - 1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toMatchObject({ response: { status: 'completed' } });
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it('rejects credentials changed in another process without overwriting them', () => {
  const { hub, root } = fixture();
  const saved = hub.save(null, { name: 'Alpha', entry, secretValue: 'first-key' }, 'en');
  writeFileSync(join(root, 'Alpha', '.env'), 'CORTICO_KEY_ALPHA=changed-key\n');
  expect(() => hub.save('Alpha', { ...saved, expectedRevision: saved.revision, secretValue: 'stale-key' }, 'en')).toThrow('changed');
  expect(readFileSync(join(root, 'Alpha', '.env'), 'utf8')).toContain('changed-key');
});

it('reports other deployment selections and live ownership without claiming stopped instances are running', () => {
  const { hub, temp } = fixture();
  hub.save(null, { name: 'Shared', entry }, 'en');
  const other = join(temp.dir, 'other');
  const data = join(other, 'custom-data'); mkdirSync(data, { recursive: true });
  writeFileSync(join(other, 'deployment.json'), '{}');
  writeFileSync(join(other, 'config.json'), JSON.stringify({ activeProvider: 'Shared', paths: { data: 'custom-data' } }));
  expect(hub.list('en').providers[0].usage).toEqual([{ name: 'other', running: false }]);
  const lock = acquireInstanceLock(data);
  try { expect(hub.list('en').providers[0].usage).toEqual([{ name: 'other', running: true }]); }
  finally { lock.release(); }
  expect(hub.list('en').providers[0].usage).toEqual([{ name: 'other', running: false }]);
});

it('probes and lists models on a browser draft with its typed key, writing nothing', async () => {
  const { hub, root, cfg } = fixture();
  const seen: Array<{ url: string; auth: string | null }> = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
    if (url.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'listed-model' }] }));
    const events: string[] = [];
    const stream = new FixtureStream(JSON.parse(String(init?.body)), event => events.push(`data: ${JSON.stringify(event)}\n\n`));
    stream.feed({ type: 'content', text: 'pong' });
    stream.finish({ promptTokens: 1, completionTokens: 1, cacheHitTokens: 0, cacheMissTokens: 1 });
    return new Response(events.join(''), { headers: { 'content-type': 'text/event-stream' } });
  });
  try {
    expect(await hub.action('draft', 'models', 'en', { entry, secretValue: 'typed-key' })).toEqual({ models: [{ id: 'listed-model' }] });
    expect(await hub.action('draft', 'test', 'en', { entry, secretValue: 'typed-key' })).toMatchObject({ ok: true, status: 200, model: 'test-model' });
    expect(seen.map(call => call.auth)).toEqual(['Bearer typed-key', 'Bearer typed-key']);
    expect(existsSync(join(root, 'draft'))).toBe(false);
    expect(cfg.providers).toEqual({});
    await expect(hub.action('draft', 'test', 'en', { entry: { ...entry, spec: undefined } })).rejects.toThrow('Model');
    expect(await hub.action('draft', 'models', 'en', { entry: { ...entry, spec: { model: '', thinking: false } } })).toEqual({ models: [{ id: 'listed-model' }] });
    await expect(hub.action('draft', 'test', 'en', { entry: { ...entry, kind: 'removed-module' } })).rejects.toThrow('unavailable');
  } finally { vi.unstubAllGlobals(); }
});

it('lists models and probes a saved endpoint without a draft; a 404 probe points at the URL and path', async () => {
  const { hub } = fixture();
  hub.save(null, { name: 'cloud', entry: {
    ...entry, spec: { model: 'test-model', thinking: true, reasoningEffort: 'low', maxTokens: 4096 },
    pricing: [{ models: ['*'], currency: 'USD', basis: 'marginal', source: 'webui', rules: [{ meter: 'input', perMillion: 1 }, { meter: 'output', perMillion: 2 }] }],
  } }, 'en');
  let status = 200;
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'test-model' }] }));
    bodies.push(JSON.parse(String(init?.body)));
    if (status !== 200) return new Response('no route', { status });
    const response = {
      id: 'r', model: 'test-model', status: 'completed', service_tier: null,
      output: [{ type: 'reasoning', id: 'rs', summary: [], content: [], encrypted_content: 'sig' }, { type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'pong', annotations: [] }] }],
      usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 4 } },
    };
    const events = [
      { type: 'response.created', response: { ...response, status: 'in_progress', output: [], usage: null } },
      ...response.output.flatMap((item, output_index) => [
        { type: 'response.output_item.added', output_index, item },
        { type: 'response.output_item.done', output_index, item },
      ]),
      { type: 'response.completed', response },
    ];
    return new Response(events.map((event, sequence_number) => `data: ${JSON.stringify({ ...event, sequence_number })}\n\n`).join(''),
      { headers: { 'content-type': 'text/event-stream' } });
  });
  try {
    expect(await hub.action('cloud', 'models', 'en')).toEqual({ models: [{ id: 'test-model' }] });
    const ok = await hub.action('cloud', 'test', 'en') as Record<string, unknown>;
    expect(ok).toMatchObject({ ok: true, status: 200, model: 'test-model', encryptedReasoning: true, usage: { input: 10, cachedInput: 4, output: 5, reasoning: null } });
    expect(ok.charges).toEqual([{ currency: 'USD', amount: 20 / 1e6 }]);
    expect(bodies[0]).toMatchObject({ max_output_tokens: PROBE_MAX_OUTPUT_TOKENS, reasoning: { effort: 'low' }, store: false });
    status = 404;
    expect(await hub.action('cloud', 'test', 'en')).toMatchObject({ ok: false, status: 404, hint: text('en').probeNoResponses });
    expect(bodies).toHaveLength(2);
  } finally { vi.unstubAllGlobals(); }
});

it('module list carries the editor sections of each module in its declared order', () => {
  const { hub, settings } = fixture();
  const sections = Object.fromEntries(hub.moduleList('en').map(module => [module.id, module.sections.map(section => section.id)]));
  expect(sections.llamacpp).toEqual(['endpoint', 'runtime', 'models', 'model', 'pricing', 'protocol']);
  expect(sections['openai-responses-compat']).toEqual(['endpoint', 'model', 'reasoning', 'pricing', 'protocol']);
  expect(hub.moduleList('en').find(module => module.id === 'llamacpp')!.sections[0]).toMatchObject({ builtin: 'connection-endpoint', title: 'Server address' });
  for (const module of hub.moduleList('en')) {
    const declared = settings.sources().find(source => source.id === `llm:${module.id}`)!.contribute('en')!.panels!;
    expect(module.sections.map(section => section.defaultOpen)).toEqual(declared.map(panel => panel.defaultOpen));
  }
  expect(hub.moduleList('en').filter(module => module.layout).map(module => module.id)).toEqual(['openai-responses-compat']);
});
it('module list carries a module layout in its own order, leaving out entries it cannot place', () => {
  const layout = [
    { id: 'link', title: 'Link', items: [{ field: 'baseUrl' }, { option: 'protocol' }, { field: 'key' }, { field: 'nowhere' }] },
    { id: 'more', title: 'More', defaultOpen: false, items: [{ caption: 'Sampling' }, { field: 'temperature' }, { panel: 'probe' }, { panel: 'absent' }] },
    { id: 'Bad Id', title: 'Dropped', items: [] },
    { id: 'link', title: 'Again', items: [{ field: 'model' }] },
    // a group left out does not take its id from a later one
    { id: 'tail', title: '', items: [] },
    { id: 'tail', title: 'Tail', items: [{ field: 'contextWindow' }] },
  ];
  const module = { ...providerModule(entry.kind), id: 'fixture-laid-out', title: 'Fixture',
    webUi: () => ({ panels: [{ id: 'probe', title: 'Probe' }], layout }) } as never;
  const { cfg, registry, file, root } = fixture();
  const settings = new ProviderSettings(cfg, registry, file, root, [module]);
  const hub = new ProviderHub(cfg, registry, settings, file, root, [module]);
  expect(hub.moduleList('en')[0]!.layout).toEqual([
    { id: 'link', title: 'Link', items: [{ field: 'baseUrl' }, { option: 'protocol' }, { field: 'key' }] },
    { id: 'more', title: 'More', defaultOpen: false, items: [{ caption: 'Sampling' }, { field: 'temperature' }, { panel: 'probe' }] },
    { id: 'tail', title: 'Tail', items: [{ field: 'contextWindow' }] },
  ]);
  // the page itself carries no layout
  expect(settings.sources()[0]!.contribute('en')).not.toHaveProperty('layout');
});
it('fills a missing address from the module default when saving', () => {
  const module = { ...providerModule(entry.kind), id: 'fixture-addressed', title: 'Fixture', defaultBaseUrl: 'https://default.test/v1' };
  const { cfg, registry, settings, file, root } = fixture();
  const hub = new ProviderHub(cfg, registry, settings, file, root, [module]);
  expect(hub.save(null, { name: 'Plan', entry: { ...entry, kind: module.id, baseUrl: '' } }, 'en').entry.baseUrl).toBe('https://default.test/v1');
});
