/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
const UI = '../../src/web/client/ui/index.ts';
const LIFE = '../../src/web/client/core/lifecycle.ts';
const FEATURE = '../../src/web/client/features/providers/index.ts';
const PROBLEM = '../../src/web/client/ui/problem.ts';
const { createWebUi } = await import(UI);
const { Lifecycle } = await import(LIFE);
const { mountProviders, providersFeature } = await import(FEATURE);
const { DONE_MS, problemPopover } = await import(PROBLEM);
const lifecycles: any[] = [];
/** 等页面处理完已发出的请求：Response 正文在有的 Node 版本里跨宏任务才读完，只排微任务不够。 */
const flush = async () => {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise((done) => setTimeout(done, 0));
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }
};
const entry = { kind: 'sample', baseUrl: 'https://model.test', spec: { model: 'test-model', thinking: false } };
const BLOCKS = { endpoint: { id: 'endpoint', title: '连接', builtin: 'connection-endpoint', defaultOpen: true }, model: { id: 'model', title: '模型与生成', builtin: 'connection-model', defaultOpen: true }, pricing: { id: 'pricing', title: '成本与计价', builtin: 'connection-pricing', defaultOpen: false }, protocol: { id: 'protocol', title: '高级协议', builtin: 'connection-protocol', defaultOpen: false } };
const DEFAULT_SECTIONS = [BLOCKS.endpoint, BLOCKS.model, BLOCKS.pricing, BLOCKS.protocol];
interface FixtureOptions { sections?: typeof DEFAULT_SECTIONS; config?: unknown[]; models?: unknown[]; usage?: Array<{ name: string; running: boolean }>; readiness?: { state: string; reason?: string }; secretConfigured?: string }
async function fixture(names = ['Alpha', 'Beta'], active = names[0] ?? '', { sections = DEFAULT_SECTIONS, config = [], models = [], usage = [], readiness = { state: 'ready' }, secretConfigured = 'none' }: FixtureOptions = {}) {
  const calls: Array<{ path: string; body: any }> = [];
  const stored = new Map<string, unknown>();
  const detail = (name: string) => ({ name, entry: structuredClone(stored.get(name) ?? entry), revision: 'r1', secretConfigured, readiness, config: [], references: [] });
  vi.stubGlobal('fetch', async (path: string, init: any) => {
    calls.push({ path, body: init.body ? JSON.parse(init.body) : null });
    let result: unknown = {};
    if (path === '/api/providers') result = { active, providers: names.map(name => ({ id: name, name, module: 'sample', moduleTitle: 'Sample driver', model: 'test-model', baseUrl: entry.baseUrl, active: name === active, usage, readiness, revision: 'r1' })) };
    else if (path === '/api/provider-modules') result = [{ id: 'sample', title: 'Sample driver', description: 'A sample connection', defaultBaseUrl: entry.baseUrl, reasoningTiers: [], serviceTiers: [], sections }];
    else if (path === '/api/provider-modules/config') result = config;
    else if (path === '/api/provider-modules/prices') result = { prices: [] };
    else if (/\/activate$/.test(path)) active = decodeURIComponent(path.split('/')[3]);
    else if (/\/delete$/.test(path)) names = names.filter(name => name !== decodeURIComponent(path.split('/')[3]));
    else if (/\/save$/.test(path)) { const body = JSON.parse(init.body); stored.set(body.name, body.entry); result = detail(body.name); }
    else if (/\/models$/.test(path)) result = { models };
    else if (/\/test$/.test(path)) result = { ok: true, status: 200, elapsedMs: 1234, model: 'probe-model', usage: { input: 10, cachedInput: 0, output: 5, reasoning: 0 }, encryptedReasoning: false, charges: [] };
    else if (/^\/api\/providers\/[^/]+$/.test(path)) result = detail(decodeURIComponent(path.split('/')[3]));
    return new Response(JSON.stringify(result), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  const root = document.createElement('div'); document.body.append(root);
  const lifecycle = new Lifecycle(() => {}); lifecycles.push(lifecycle);
  const ui = createWebUi({ memo: { get: (_: string, fallback: unknown) => fallback, set: () => {} }, overlayHost: document.body, signal: lifecycle.signal, doc: document });
  const ctx = { root, ui, lifecycle, signal: lifecycle.signal, route: { segments: ['providers'] }, router: { route: { segments: ['providers'], query: {} }, navigate: () => {}, addLeaveDecision: () => ({ dispose() {} }), onChange: () => ({ dispose() {} }) }, onError: (error: unknown) => { throw error; }, capabilities: {} };
  await mountProviders(ctx); await flush(); return { root, calls, ctx };
}
/** A card's round mark: its mode and the reason or action it names. */
const mark = (root: ParentNode, name: string) => { const el = root.querySelector(`[data-provider="${name}"] .connection-state`) as HTMLElement; return { mode: el.dataset.mode, label: el.getAttribute('aria-label') }; };
afterEach(() => { lifecycles.splice(0).forEach(life => life.dispose()); vi.unstubAllGlobals(); document.body.replaceChildren(); localStorage.clear(); });
it('uses one connection navigation entry without provider lamps', () => { expect(providersFeature.route).toBe('providers'); expect(providersFeature.lampId).toBeUndefined(); });
it('selection preserves active connection and card DOM', async () => {
  const { root, calls } = await fixture();
  const cards = [...root.querySelectorAll('.connection-card')];
  (cards[1] as HTMLElement).click(); await flush();
  expect(root.querySelectorAll('.connection-card')[0]).toBe(cards[0]);
  expect(cards[0].classList.contains('is-active')).toBe(true);
  expect(cards[1].classList.contains('is-selected')).toBe(true);
  expect(calls.some(call => call.path.endsWith('/activate'))).toBe(false);
});
it('activation leaves selected detail and unsaved input in place', async () => {
  const { root } = await fixture();
  const input = root.querySelector('[aria-label="供应商名称"]') as HTMLInputElement;
  input.value = 'Edited'; input.dispatchEvent(new Event('input'));
  (root.querySelectorAll('.connection-card')[1].querySelector('.connection-state[data-mode="connect"]') as HTMLButtonElement).click(); await flush();
  expect(root.querySelector('[aria-label="供应商名称"]')).toBe(input);
  expect(input.value).toBe('Edited');
  expect(root.querySelectorAll('.connection-card')[1].classList.contains('is-active')).toBe(true);
});
it('new drafts make no server mutation and cancel removes the card', async () => {
  const { root, calls } = await fixture([]);
  expect(root.textContent).toContain('还没有模型供应商');
  (root.querySelector('.connection-create > button') as HTMLButtonElement).click(); await flush();
  expect(root.querySelectorAll('.connection-card')).toHaveLength(1);
  expect(root.querySelector('.connection-state')?.getAttribute('data-mode')).toBe('draft');
  expect(calls.filter(call => call.body && call.path !== '/api/provider-modules/config')).toHaveLength(0);
  ([...root.querySelectorAll('button')].find(button => button.textContent === '放弃更改') as HTMLButtonElement).click(); await flush();
  expect(root.querySelectorAll('.connection-card')).toHaveLength(0);
});
it('field editing is local and saved modules stay readonly', async () => {
  const { root, calls } = await fixture();
  const input = root.querySelector('[aria-label="API 地址"]') as HTMLInputElement;
  input.value = 'https://edited.test'; input.dispatchEvent(new Event('input')); await flush();
  expect(calls.some(call => call.path.endsWith('/save'))).toBe(false);
  expect(root.querySelector('select[aria-label="供应商类型"]')).toBeNull();
  expect((root.querySelector('input[aria-label="供应商类型"]') as HTMLInputElement).readOnly).toBe(true);
  expect(([...root.querySelectorAll('details')].find(card => card.textContent?.includes('成本与计价')) as HTMLDetailsElement).open).toBe(false);
});
it('the editor lays its sections out in the order the module declared', async () => {
  const { root } = await fixture(['Alpha'], 'Alpha', { sections: [BLOCKS.model, BLOCKS.protocol, BLOCKS.endpoint] });
  expect([...root.querySelectorAll('.connection-flow .connection-step h3')].map(node => node.textContent)).toEqual(['模型', '高级设置', '连接']);
  expect(root.querySelector('.connection-identity [aria-label="供应商名称"]')).not.toBeNull();
});
it('missing active references are displayed without selecting a replacement as active', async () => {
  const { root } = await fixture(['Alpha'], 'Gone');
  expect(root.textContent).toContain('当前模型供应商不存在，配置中引用：Gone');
  expect(root.querySelector('.is-active')).toBeNull();
});

it('edits persist as a browser draft on their own and restore after remount without touching the server', async () => {
  const { root, ctx, calls } = await fixture();
  const input = root.querySelector('[aria-label="API 地址"]') as HTMLInputElement;
  input.value = 'https://draft.test'; input.dispatchEvent(new Event('input')); await flush();
  expect(calls.some(call => call.path.endsWith('/save'))).toBe(false);
  expect(mark(root, 'Alpha')).toEqual({ mode: 'draft', label: '草稿' });
  ctx.lifecycle.dispose(); root.remove();
  const remounted = await fixture();
  expect((remounted.root.querySelector('[aria-label="API 地址"]') as HTMLInputElement).value).toBe('https://draft.test');
});
it('a form edited back to its saved state drops the draft', async () => {
  const { root } = await fixture();
  const input = root.querySelector('[aria-label="API 地址"]') as HTMLInputElement;
  input.value = 'https://draft.test'; input.dispatchEvent(new Event('input')); await flush();
  input.value = entry.baseUrl; input.dispatchEvent(new Event('input')); await flush();
  expect(mark(root, 'Alpha').mode).toBe('current');
  expect(localStorage.length === 0 || !Object.values(localStorage).join('').includes('draft.test')).toBe(true);
});
it('switching away keeps the edits and shows them again on return', async () => {
  const { root } = await fixture();
  const input = root.querySelector('[aria-label="API 地址"]') as HTMLInputElement;
  input.value = 'https://draft.test'; input.dispatchEvent(new Event('input')); await flush();
  (root.querySelectorAll('.connection-card')[1] as HTMLElement).click(); await flush();
  expect(document.querySelector('dialog')).toBeNull();
  expect(root.querySelectorAll('.connection-card')[1].classList.contains('is-selected')).toBe(true);
  (root.querySelectorAll('.connection-card')[0] as HTMLElement).click(); await flush();
  expect((root.querySelector('[aria-label="API 地址"]') as HTMLInputElement).value).toBe('https://draft.test');
});

it('uses the shared page heading and never persists API Keys in browser drafts', async () => {
  const { root } = await fixture();
  expect(root.querySelector('header.featureintro > h1.pagetitle')?.textContent).toBe('模型供应商');
  const key = root.querySelector('[aria-label="API Key"]') as HTMLInputElement;
  key.value = 'private-test-key'; key.dispatchEvent(new Event('input')); await flush();
  expect(mark(root, 'Alpha').mode).toBe('draft');
  expect(Object.values(localStorage).join('')).not.toContain('private-test-key');
});
it('a new draft keeps its card when the operator switches away', async () => {
  const { root } = await fixture();
  (root.querySelector('.connection-create > button') as HTMLButtonElement).click(); await flush();
  expect(root.querySelector('.connection-card .connection-name')?.textContent).toBe('未命名供应商');
  const input = root.querySelector('[aria-label="供应商名称"]') as HTMLInputElement;
  input.value = 'Unsaved'; input.dispatchEvent(new Event('input')); await flush();
  (root.querySelector('[data-provider="Alpha"]') as HTMLElement).click(); await flush();
  expect(root.querySelectorAll('.connection-card')).toHaveLength(3);
  expect(root.querySelector('.connection-card .connection-name')?.textContent).toBe('Unsaved');
  expect(root.querySelector('.is-selected')?.getAttribute('data-provider')).toBe('Alpha');
});

it('each copy is a new card on top, kept for the next visit', async () => {
  const { root, ctx } = await fixture();
  const names = (page: Element) => [...page.querySelectorAll('.connection-cards .connection-name')].map(node => node.textContent);
  const copy = () => (root.querySelector('[data-provider="Alpha"] .connection-copy') as HTMLButtonElement).click();
  copy(); await flush(); copy(); await flush();
  const expected = ['Alpha-Copy-2', 'Alpha-Copy', 'Alpha', 'Beta'];
  expect(names(root)).toEqual(expected);
  ctx.lifecycle.dispose(); root.remove();
  expect(names((await fixture()).root)).toEqual(expected);
});

it('New opens the card nothing was entered in, and makes another beside one with a name', async () => {
  const { root } = await fixture();
  const create = () => (root.querySelector('.connection-create > button') as HTMLButtonElement).click();
  const fresh = () => [...root.querySelectorAll<HTMLElement>('.connection-card')].map(card => card.dataset.provider!).filter(id => id.startsWith('/new'));
  create(); await flush(); create(); await flush();
  expect(fresh()).toEqual(['/new']);
  const input = root.querySelector('[aria-label="供应商名称"]') as HTMLInputElement;
  input.value = 'Mine'; input.dispatchEvent(new Event('input'));
  create(); await flush();
  expect(fresh()).toEqual(['/new-2', '/new']);
});

it('ordinary connection names do not inherit phantom browser drafts', async () => {
  const { root } = await fixture(['constructor']);
  expect(mark(root, 'constructor').mode).toBe('current');
  expect(root.querySelector('[aria-label="供应商名称"]')?.getAttribute('aria-invalid')).not.toBe('true');
});

it('deleting from a card asks in a dialog and carries the revision it listed', async () => {
  const { root, calls } = await fixture();
  const erase = root.querySelector('[data-provider="Beta"] .connection-erase') as HTMLButtonElement;
  const dialog = () => document.querySelector('.confirm-card');
  erase.click(); await flush();
  expect(dialog()?.textContent).toContain('删除');
  expect(calls.some(call => call.path.endsWith('/delete'))).toBe(false);
  // 取消:什么都不发
  (dialog()!.querySelector('button:not(.danger)') as HTMLButtonElement).click(); await flush();
  expect(calls.some(call => call.path.endsWith('/delete'))).toBe(false);
  erase.click(); await flush();
  ([...dialog()!.querySelectorAll('button')].find(button => button.classList.contains('danger')) as HTMLButtonElement).click(); await flush();
  const deletion = calls.find(call => call.path.endsWith('/delete'))!;
  expect(deletion.path).toBe('/api/providers/Beta/delete');
  expect(deletion.body).toEqual({ expectedRevision: 'r1' });
  expect(root.querySelector('[data-provider="Beta"]')).toBeNull();
});

it('cards carry no probe; the saved connection is tested from its detail form', async () => {
  const { root, calls } = await fixture();
  expect(root.querySelector('.connection-card button:not(.connection-state):not(.connection-tool)')).toBeNull();
  ([...root.querySelectorAll('button')].find(button => button.textContent === '测试连接') as HTMLButtonElement).click(); await flush();
  expect(calls.some(call => call.path === '/api/providers/Alpha/test')).toBe(true);
  expect(root.querySelector('.connection-actions .connection-test')?.textContent).toMatch(/HTTP 200.*probe-model/);
});

it('an edit takes back a test result, and one still running is not shown', async () => {
  const { root } = await fixture();
  const button = [...root.querySelectorAll('button')].find(el => el.textContent === '测试连接') as HTMLButtonElement;
  const said = () => root.querySelector('.connection-test')!.textContent;
  const type = (value: string) => { const url = root.querySelector('[aria-label="API 地址"]') as HTMLInputElement; url.value = value; url.dispatchEvent(new Event('input')); };
  button.click(); await flush();
  expect(said()).toContain('200');
  type('https://wrong.test');
  expect(said()).toBe('');
  button.click(); type('https://other.test'); await flush();
  expect(said()).toBe('');
  expect(button.disabled).toBe(false);
});

it('a success shows beside its control and goes by itself; an error that replaces it stays', () => {
  vi.useFakeTimers();
  const life = new AbortController();
  try {
    const button = document.createElement('button'); document.body.append(button);
    const popup = problemPopover(document, life.signal);
    const shown = () => document.querySelector('.extension-problem:not(.hidden)');
    popup.show(button, 'Works', 'ok');
    expect(shown()?.getAttribute('role')).toBe('status');
    vi.advanceTimersByTime(DONE_MS); expect(shown()).toBeNull();
    popup.show(button, 'Works', 'ok'); popup.show(button, 'Failed');
    vi.advanceTimersByTime(DONE_MS);
    expect(shown()?.getAttribute('role')).toBe('alert');
  } finally { life.abort(); vi.useRealTimers(); }
});

it('the editor probes and lists models on the unsaved form, key included, without saving', async () => {
  const { root, calls } = await fixture();
  const url = root.querySelector('[aria-label="API 地址"]') as HTMLInputElement;
  url.value = 'https://edited.test'; url.dispatchEvent(new Event('input'));
  const key = root.querySelector('[aria-label="API Key"]') as HTMLInputElement;
  key.value = 'typed-key'; key.dispatchEvent(new Event('input'));
  ([...root.querySelectorAll('button')].find(button => button.textContent === '测试连接') as HTMLButtonElement).click(); await flush();
  const probe = calls.find(call => call.path === '/api/providers/Alpha/test')!;
  expect(probe.body).toMatchObject({ entry: { baseUrl: 'https://edited.test' }, secretValue: 'typed-key' });
  ([...root.querySelectorAll('button')].find(button => button.textContent === '获取模型列表') as HTMLButtonElement).click(); await flush();
  expect(calls.find(call => call.path === '/api/providers/Alpha/models')!.body).toMatchObject({ entry: { baseUrl: 'https://edited.test' } });
  expect(calls.some(call => call.path.endsWith('/save'))).toBe(false);
});

it('fetched models become the model field\'s suggestions; picking one fills the context window and images, leaving max output to the operator', async () => {
  const models = [{ id: 'alpha-mini', displayName: 'Alpha Mini', contextWindow: 32000, maxOutputTokens: 8000, inputImages: true }, { id: 'beta-text', inputImages: false }];
  const { root } = await fixture(['Alpha'], 'Alpha', { models });
  const model = root.querySelector('[aria-label="模型"]') as HTMLInputElement;
  ([...root.querySelectorAll('button')].find(button => button.textContent === '获取模型列表') as HTMLButtonElement).click(); await flush();
  const list = document.getElementById(model.getAttribute('list')!) as HTMLDataListElement;
  expect([...list.options].map(option => [option.value, option.textContent])).toEqual([['alpha-mini', 'Alpha Mini'], ['beta-text', 'beta-text']]);
  const images = root.querySelector('[aria-label="接受图片"]') as HTMLSelectElement;
  model.value = 'alpha-mini'; model.dispatchEvent(new Event('input')); model.dispatchEvent(new Event('change')); await flush();
  expect((root.querySelector('[aria-label="上下文上限"]') as HTMLInputElement).value).toBe('32000');
  expect(images.value).toBe('true');
  expect((root.querySelector('[aria-label="最大输出 token"]') as HTMLInputElement).value).toBe('');
  expect(root.textContent).toContain('8000');
  expect(mark(root, 'Alpha').mode).toBe('draft');
  model.value = 'beta-text'; model.dispatchEvent(new Event('input')); model.dispatchEvent(new Event('change')); await flush();
  expect(images.value).toBe('false');
  expect(root.textContent).not.toContain('8000');
});

it('keeps what was typed while a save was on its way as a draft of the saved connection', async () => {
  const { root, calls } = await fixture(['Alpha'], 'Alpha', { config: [] });
  const base = globalThis.fetch;
  let release = () => {};
  vi.stubGlobal('fetch', async (path: string, init: any) => {
    if (!path.endsWith('/save')) return base(path, init);
    calls.push({ path, body: JSON.parse(init.body) });
    await new Promise<void>(done => { release = done; });
    return new Response(JSON.stringify({ name: 'Alpha', entry: JSON.parse(init.body).entry, revision: 'r2', secretConfigured: 'none', readiness: { state: 'ready' }, config: [], references: [] }), { status: 200 });
  });
  const address = () => root.querySelector('[aria-label="API 地址"]') as HTMLInputElement;
  const type = (value: string) => { address().value = value; address().dispatchEvent(new Event('input')); };
  type('https://model.test/one');
  ([...root.querySelectorAll('button')].find(button => button.textContent === '保存') as HTMLButtonElement).click(); await flush();
  type('https://model.test/two');
  release(); await flush();
  expect(address().value).toBe('https://model.test/two');
  expect(root.querySelector('.connection-state')?.getAttribute('data-mode')).toBe('draft');
});
it('a saved connection offers discard only while the form differs from what is saved', async () => {
  const { root } = await fixture();
  const cancel = () => [...root.querySelectorAll('button')].find(button => button.textContent === '放弃更改') as HTMLButtonElement;
  expect(cancel().hidden).toBe(true);
  const input = root.querySelector('[aria-label="API 地址"]') as HTMLInputElement;
  input.value = 'https://draft.test'; input.dispatchEvent(new Event('input')); await flush();
  expect(cancel().hidden).toBe(false);
  cancel().click(); await flush();
  expect((root.querySelector('[aria-label="API 地址"]') as HTMLInputElement).value).toBe(entry.baseUrl);
  expect(cancel().hidden).toBe(true);
});

it('keeps the editor in place and inert while discard reloads its saved data', async () => {
  const { root } = await fixture();
  const input = root.querySelector('[aria-label="API 地址"]') as HTMLInputElement;
  input.value = 'https://draft.test'; input.dispatchEvent(new Event('input')); await flush();
  const originalFetch = globalThis.fetch;
  let release!: () => void;
  const reload = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/providers/Alpha') await reload;
    return originalFetch(path, init);
  });
  ([...root.querySelectorAll('button')].find(button => button.textContent === '放弃更改') as HTMLButtonElement).click();
  await flush();
  expect(root.querySelector('[aria-label="API 地址"]')).toBe(input);
  expect(input.value).toBe('https://draft.test');
  expect(root.querySelector('.connection-detail')!.hasAttribute('inert')).toBe(true);
  release(); await flush();
  expect(root.querySelector('.connection-detail')!.hasAttribute('inert')).toBe(false);
  expect(root.querySelector('[aria-label="API 地址"]')).not.toBe(input);
  expect((root.querySelector('[aria-label="API 地址"]') as HTMLInputElement).value).toBe(entry.baseUrl);
});

it('a new connection uses the declared initial section states and marks required fields', async () => {
  const { root } = await fixture();
  (root.querySelector('.connection-create > button') as HTMLButtonElement).click(); await flush();
  expect(root.querySelector('.connection-flow')).toBeNull();
  const select = root.querySelector('select[aria-label="供应商类型"]') as HTMLSelectElement;
  // the empty choice is a placeholder that cannot be chosen again
  expect(select.options[0]!.disabled).toBe(true);
  select.value = 'sample'; select.dispatchEvent(new Event('change')); await flush();
  expect(root.querySelector('.connection-flow')).not.toBeNull();
  const folds = [...root.querySelectorAll<HTMLDetailsElement>('.connection-flow > .connection-step > details')];
  expect(folds.map(section => section.open)).toEqual([true, true, false, false]);
  expect([...root.querySelectorAll('.fieldlabel')].map(label => label.textContent)).toEqual(expect.arrayContaining(['供应商类型 *', 'API 地址 *']));
  expect((root.querySelector('select[aria-label="接受图片"]') as HTMLSelectElement).value).toBe('true');
});

it('marks a card with one sign: a problem with its reason, another running bot among them; a stopped bot is not judged', async () => {
  const unavailable = await fixture(['Alpha'], '', { readiness: { state: 'needs-setup', reason: '缺少 API Key。' } });
  expect(mark(unavailable.root, 'Alpha')).toEqual({ mode: 'problem', label: '需要完善配置，缺少 API Key。' });
  // the editor states it too
  expect(unavailable.root.querySelector('.connection-actions')!.textContent).toContain('缺少 API Key。');
  unavailable.ctx.lifecycle.dispose(); unavailable.root.remove();
  const occupied = await fixture(['Alpha'], 'Alpha', { usage: [{ name: 'Other', running: true }] });
  expect(mark(occupied.root, 'Alpha')).toEqual({ mode: 'problem', label: '其他实例使用中：Other' });
  // a problem mark opens the card instead of making it current
  (occupied.root.querySelector('.connection-state') as HTMLButtonElement).click(); await flush();
  expect(occupied.calls.some(call => call.path.endsWith('/activate'))).toBe(false);
  occupied.ctx.lifecycle.dispose(); occupied.root.remove();
  const idle = await fixture(['Alpha', 'Beta'], 'Alpha', { usage: [{ name: 'Other', running: false }] });
  expect(mark(idle.root, 'Alpha')).toEqual({ mode: 'current', label: '当前模型' });
  expect(mark(idle.root, 'Beta')).toEqual({ mode: 'connect', label: '设为当前供应商' });
});

it('saved keys show a masked placeholder without staging a replacement secret', async () => {
  const { root, calls } = await fixture(['Alpha'], 'Alpha', { secretConfigured: 'file' });
  const key = root.querySelector('[aria-label="API Key"]') as HTMLInputElement;
  expect(key.type).toBe('password');
  expect(key.placeholder).toBe('••••••••');
  expect(key.value).toBe('');
  ([...root.querySelectorAll('button')].find(button => button.textContent === '保存') as HTMLButtonElement).click(); await flush();
  expect(calls.find(call => call.path.endsWith('/save'))?.body).not.toHaveProperty('secretValue');
});

it('an address on another origin asks for the key again or for leave to use the saved one, and forgets that leave when the origin changes', async () => {
  const { root, calls } = await fixture(['Alpha'], 'Alpha', { secretConfigured: 'file' });
  const url = root.querySelector('[aria-label="API 地址"]') as HTMLInputElement;
  const key = root.querySelector('[aria-label="API Key"]') as HTMLInputElement;
  const ask = root.querySelector('.connection-key-moved') as HTMLElement;
  const keep = ask.querySelector('input') as HTMLInputElement;
  const press = async (label: string) => { ([...root.querySelectorAll('button')].find(button => button.textContent === label) as HTMLButtonElement).click(); await flush(); };
  const type = (input: HTMLInputElement, value: string) => { input.value = value; input.dispatchEvent(new Event('input')); };
  const saves = () => calls.filter(call => call.path.endsWith('/save')).map(call => call.body);
  type(url, 'https://model.test/v2'); expect(ask.hidden).toBe(true);
  type(url, 'https://other.test'); expect(ask.hidden).toBe(false);
  expect(key.placeholder).toBe('输入 API Key');
  await press('保存'); await press('测试连接');
  expect(calls.some(call => /\/(?:save|test)$/.test(call.path))).toBe(false);
  expect(key.getAttribute('aria-invalid')).toBe('true');
  keep.checked = true; keep.dispatchEvent(new Event('change'));
  expect(key.placeholder).toBe('••••••••');
  await press('测试连接');
  expect(calls.find(call => call.path.endsWith('/test'))!.body).toMatchObject({ entry: { baseUrl: 'https://other.test' }, moveSecret: true });
  type(url, 'https://third.test'); expect(keep.checked).toBe(false);
  type(key, 'typed-key'); expect(ask.hidden).toBe(true);
  await press('保存');
  expect(saves()).toHaveLength(1);
  expect(saves()[0]).toMatchObject({ entry: { baseUrl: 'https://third.test' }, secretValue: 'typed-key' });
  expect(saves()[0]).not.toHaveProperty('moveSecret');
});

it('the protocol section edits maxRetryAfterMs in seconds; a blank field leaves the key out of the saved entry', async () => {
  const connection = { id: 'llm.sample.Alpha.connection', owner: 'provider:sample', schema: { type: 'object', title: 'Alpha', properties: {
    'providers.Alpha.maxRetryAfterMs': { type: 'integer', nullable: true, title: '重试等待上限', 'x-scale': 1000, 'x-suffix': 's' } } } };
  const { root, calls } = await fixture(['Alpha'], 'Alpha', { config: [connection] });
  const input = () => root.querySelector('[aria-label="重试等待上限"]') as HTMLInputElement;
  const save = (value: string) => { input().value = value; input().dispatchEvent(new Event('change')); ([...root.querySelectorAll('button')].find(button => button.textContent === '保存') as HTMLButtonElement).click(); };
  const saves = () => calls.filter(call => call.path.endsWith('/save')).map(call => call.body.entry);
  save('90'); await flush();
  expect(saves().at(-1)).toMatchObject({ maxRetryAfterMs: 90_000 });
  save(''); await flush();
  expect(saves().at(-1)).not.toHaveProperty('maxRetryAfterMs');
});

it('a reading of the list that answers after a newer one is dropped', async () => {
  const { root } = await fixture();
  const answer = globalThis.fetch;
  let release: (() => void) | undefined;
  // the periodic reading is held back and carries the list as it was; removing a card reads the list again meanwhile
  vi.stubGlobal('fetch', async (path: string, init: any) => {
    const response = await answer(path, init);
    if (path === '/api/providers' && !release) await new Promise<void>((done) => { release = done; });
    return response;
  });
  await vi.waitFor(() => expect(release).toBeDefined(), { timeout: 8000 });
  const beta = () => root.querySelector('[data-provider="Beta"]');
  (beta()!.querySelector('.connection-erase') as HTMLButtonElement).click(); await flush();
  (document.querySelector('.modal .btn.danger, .modal .btn.primary') as HTMLButtonElement).click(); await flush();
  expect(beta()).toBeNull();
  release!(); await flush();
  expect(beta()).toBeNull();
}, 15000);
