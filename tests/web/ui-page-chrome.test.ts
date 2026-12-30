// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const { pageBadges } = (await import('../../src/web/client/ui/page-badges.ts')) as Any;
const { placeOverflowPopover } = (await import('../../src/web/client/ui/overflow-popover.ts')) as Any;
const { watchPageScrollInset } = (await import('../../src/web/client/ui/page.ts')) as Any;
const { pageTabs } = (await import('../../src/web/client/ui/page-tabs.ts')) as Any;
const { WebUiPageHost } = (await import('../../src/web/client/webui-pages/host.ts')) as Any;
const { S: WORLD } = (await import('../../src/web/client/features/worlds/strings.ts')) as Any;

type Any = any;
/** 查询结果按 Any 用:测试里节点必在,缺了就让断言或调用直接失败。 */
const $ = (sel: string, from: ParentNode = document): Any => from.querySelector(sel);
const $$ = (sel: string, from: ParentNode = document): Any[] => [...from.querySelectorAll(sel)];
let life: Any, resize: Any;
beforeEach(() => {
  life = new AbortController();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: Any) { resize = callback; }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { life.abort(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('fits badges on one line and preserves every hidden badge through narrowing, expansion and cleanup', () => {
  let width = 250;
  const badges = ['ready', 'online', 'watching', 'idle'].map((text: Any) => {
    const el = document.createElement('span'); el.className = 'pill'; el.textContent = text; return el;
  });
  vi.spyOn(HTMLElement.prototype as Any, 'getBoundingClientRect').mockImplementation(function (this: Any) {
    const w = this.classList.contains('page-badge-more') ? 30 : 100;
    return { x: 0, y: 0, left: 0, right: w, top: 0, bottom: 22, width: w, height: 22 };
  });
  const row = pageBadges(document, document.body, life.signal, badges).el;
  row.style.columnGap = '6px';
  Object.defineProperty(row, 'clientWidth', { get: () => width });
  document.body.append(row);
  resize();
  const more = $('button', row);
  const pop = $('.page-badge-pop');
  expect([...row.children].map((el: Any) => el.textContent)).toEqual(['ready', 'online', '+2']);
  more.focus();
  expect(pop.hidden).toBe(false);
  resize();
  expect(document.activeElement).toBe(more);
  expect(pop.hidden).toBe(false);
  document.dispatchEvent(new Event('scroll'));
  expect(pop.hidden).toBe(false);
  expect([...pop.children]).toEqual(badges.slice(2));
  more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(pop.hidden).toBe(true);
  resize();
  expect(document.activeElement).toBe(more);
  expect(pop.hidden).toBe(true);
  more.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  expect(document.activeElement).toBe(pop);
  expect(pop.hidden).toBe(false);
  pop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(document.activeElement).toBe(more);
  expect(pop.hidden).toBe(true);
  width = 80; resize();
  expect(row.textContent).toBe('+4');
  more.click();
  expect([...pop.children]).toEqual(badges);
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(pop.hidden).toBe(true);
  width = 500; resize();
  expect([...row.children]).toEqual(badges);
  expect(pop.children.length).toBe(0);
  life.abort();
  expect(pop.isConnected).toBe(false);
});

it('moves the tab indicator between wrapped rows only after navigation is accepted', () => {
  const selected: Any[] = [];
  const tabs = pageTabs(document, life.signal, [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }], { value: 'a', onSelect: (v: Any) => selected.push(v) });
  document.body.append(tabs.el);
  const labels = $$('.pagetab > span', tabs.el);
  let secondRow = 60;
  labels.forEach((label: Any, index: Any) => {
    Object.defineProperties(label, { offsetLeft: { get: () => 10 + index * 80 }, offsetWidth: { get: () => 60 }, offsetTop: { get: () => index ? secondRow : 10 }, offsetHeight: { get: () => 22 } });
  });
  resize();
  const firstY = parseFloat(tabs.el.style.getPropertyValue('--tab-y'));
  $$('button', tabs.el)[1].click();
  expect(selected).toEqual(['b']);
  expect(parseFloat(tabs.el.style.getPropertyValue('--tab-y'))).toBe(firstY);
  tabs.setValue('b');
  expect(tabs.el.dataset.line).toBe('appear');
  resize();
  expect(tabs.el.dataset.line).toBe('appear');
  tabs.setValue('a');
  expect(tabs.el.dataset.line).toBe('appear');
  tabs.setValue('b');
  expect(tabs.el.dataset.line).toBe('appear');
  const wrappedY = parseFloat(tabs.el.style.getPropertyValue('--tab-y'));
  expect(wrappedY - firstY).toBe(labels[1].offsetTop - labels[0].offsetTop);
  secondRow = 10; resize();
  expect(parseFloat(tabs.el.style.getPropertyValue('--tab-y'))).toBe(firstY);
  tabs.setValue('a');
  expect(tabs.el.dataset.line).toBe('');
});


it.each([
  { bounds: [200, 900], trigger: [850, 890], expected: [530, 360] },
  { bounds: [200, 900], trigger: [210, 250], expected: [200, 360] },
  { bounds: [200, 450], trigger: [400, 440], expected: [200, 250] },
  { bounds: [200, 900], trigger: [890, 930], expected: [540, 360] },
])('keeps overflow within its content edges: %j', ({ bounds, trigger, expected }) => {
  const content = document.createElement('div');
  const anchor = document.createElement('button');
  const pop = document.createElement('div');
  // 10px each side stay free for the page's scrollbar
  content.className = 'featureslot'; content.append(anchor);
  (content as Any).getBoundingClientRect = () => ({ left: bounds[0] - 10, width: bounds[1] - bounds[0] + 20 });
  (anchor as Any).getBoundingClientRect = () => ({ left: trigger[0], right: trigger[1], top: 80, bottom: 100 });
  Object.defineProperty(pop, 'offsetWidth', { get: () => parseFloat(pop.style.maxWidth) });
  (pop as Any).getBoundingClientRect = () => ({ width: parseFloat(pop.style.maxWidth), height: 40 });
  placeOverflowPopover(pop, anchor);
  expect([parseFloat(pop.style.left), parseFloat(pop.style.maxWidth)]).toEqual(expected);
  expect(parseFloat(pop.style.left) + pop.offsetWidth).toBeLessThanOrEqual(bounds[1]);
  expect(parseFloat(pop.style.left)).toBeGreaterThanOrEqual(bounds[0]);
});


it.each([{ top: 100, bottom: 122, above: false }, { top: 680, bottom: 702, above: true }])('fits tall overflow beside its trigger: %j', ({top, bottom, above}) => {
  const content = document.createElement('div'), anchor = document.createElement('button'), pop = document.createElement('div');
  (content as Any).getBoundingClientRect = () => ({left: 200, right: 900});
  (anchor as Any).getBoundingClientRect = () => ({left: 850, right: 880, top, bottom});
  Object.defineProperty(pop, 'scrollHeight', {get: () => 1200});
  (pop as Any).getBoundingClientRect = () => ({width: 360, height: parseFloat(pop.style.maxHeight)});
  placeOverflowPopover(pop, anchor);
  const y = parseFloat(pop.style.top), height = parseFloat(pop.style.maxHeight);
  expect(y).toBeGreaterThanOrEqual(8);
  expect(y + height).toBeLessThanOrEqual(innerHeight - 8);
  if (above) expect(y + height).toBeLessThan(top);
  else expect(y).toBeGreaterThan(bottom);
});


it('narrows the gap between tabs that do not fit before they wrap, down to a limit', () => {
  const tabs = pageTabs(document, life.signal, ['a', 'b', 'c'].map((value) => ({ value, label: value })), { value: 'a' });
  document.body.append(tabs.el);
  let room = 400;
  Object.defineProperty(tabs.el, 'clientWidth', { get: () => room });
  for (const tab of tabs.el.children) {
    Object.defineProperty(tab, 'offsetWidth', { get: () => 100 });
    (tab as Any).getBoundingClientRect = () => ({ width: 100 });
  }
  const gap = (width: number) => { room = width; resize(); return parseFloat(tabs.el.style.getPropertyValue('--tab-gap')); };
  const [full, tight, least, wrapped] = [gap(400), gap(340), gap(320), gap(200)];
  expect(tight).toBe(20);
  expect(full).toBeGreaterThan(tight);
  expect(least).toBeLessThan(tight);
  expect(wrapped).toBe(least);
});


it('accounts for popup width after the height limit adds a scrollbar', () => {
  const content = document.createElement('div'), anchor = document.createElement('button'), pop = document.createElement('div');
  (content as Any).getBoundingClientRect = () => ({left: 200, right: 900});
  (anchor as Any).getBoundingClientRect = () => ({left: 860, right: 900, top: 80, bottom: 100});
  Object.defineProperty(pop, 'scrollHeight', {get: () => 1200});
  (pop as Any).getBoundingClientRect = () => ({width: pop.style.maxHeight ? 220 : 200, height: 200});
  placeOverflowPopover(pop, anchor);
  expect(parseFloat(pop.style.left) + pop.getBoundingClientRect().width).toBe(900);
});

it('updates the scroll inset when sticky headings resize or are replaced, and releases it on disposal', async () => {
  const slot = document.createElement('div');
  document.body.append(slot);
  watchPageScrollInset(slot, life.signal);
  const heading = (height: Any, sticky: Any = true) => {
    const el = document.createElement('header');
    el.className = 'featureintro';
    el.style.position = sticky ? 'sticky' : 'static';
    el.style.top = '0px';
    vi.spyOn(el as Any, 'getBoundingClientRect').mockImplementation(() => ({ height: Number(el.dataset.height), bottom: Number(el.dataset.height) + Number(el.dataset.top ?? 0) }));
    el.dataset.height = String(height);
    return el;
  };
  const head = heading(80);
  slot.append(head);
  await Promise.resolve();
  expect(slot.style.getPropertyValue('--page-scroll-inset')).toBe('80px');
  head.dataset.height = '110'; resize();
  expect(slot.style.getPropertyValue('--page-scroll-inset')).toBe('110px');
  slot.replaceChildren(heading(90, false));
  await Promise.resolve();
  expect(slot.style.getPropertyValue('--page-scroll-inset')).toBe('0px');
  slot.replaceChildren(heading(100));
  await Promise.resolve();
  expect(slot.style.getPropertyValue('--page-scroll-inset')).toBe('100px');
  const toolbar = heading(50);
  toolbar.className = 'prompt-toolbar';
  toolbar.dataset.top = '100';
  slot.replaceChildren(heading(80, false), toolbar);
  await Promise.resolve();
  expect(slot.style.getPropertyValue('--page-scroll-inset')).toBe('150px');
  toolbar.dataset.top = '0';
  slot.dispatchEvent(new Event('scroll'));
  expect(slot.style.getPropertyValue('--page-scroll-inset')).toBe('50px');
  slot.replaceChildren();
  await Promise.resolve();
  expect(slot.style.getPropertyValue('--page-scroll-inset')).toBe('0px');
  life.abort();
  slot.append(heading(120));
  await Promise.resolve();
  expect(slot.style.getPropertyValue('--page-scroll-inset')).toBe('');
});

it('replaces the badges in place: an open overflow popup stays open with focus on its trigger, and closes once nothing overflows', () => {
  const make = (labels: string[]) => labels.map((text) => {
    const el = document.createElement('span'); el.className = 'pill'; el.textContent = text; return el;
  });
  vi.spyOn(HTMLElement.prototype as Any, 'getBoundingClientRect').mockImplementation(function (this: Any) {
    const w = this.classList.contains('page-badge-more') ? 30 : 100;
    return { x: 0, y: 0, left: 0, right: w, top: 0, bottom: 22, width: w, height: 22 };
  });
  const bar = pageBadges(document, document.body, life.signal, make(['ready', 'online', 'watching', 'idle']));
  bar.el.style.columnGap = '6px';
  Object.defineProperty(bar.el, 'clientWidth', { get: () => 250 });
  document.body.append(bar.el);
  resize();
  const more = $('button', bar.el);
  const pop = $('.page-badge-pop');
  more.focus();
  expect(pop.hidden).toBe(false);

  bar.update(make(['ready', 'busy', 'watching', 'idle']));
  expect([...bar.el.children].map((el: Any) => el.textContent)).toEqual(['ready', 'busy', '+2']);
  expect([...pop.children].map((el: Any) => el.textContent)).toEqual(['watching', 'idle']);
  expect(pop.hidden).toBe(false);
  expect(document.activeElement).toBe(more);

  bar.update(make(['solo']));
  expect([...bar.el.children].map((el: Any) => el.textContent)).toEqual(['solo']);
  expect(pop.hidden).toBe(true);
});

/** A page host over one page whose manifest entry the test rewrites between fetches. */
const pageHost = (root: HTMLElement, page: () => Any, mount: (ctx: Any) => void = () => {}) => new WebUiPageHost({
  doc: document,
  root,
  overlayHost: document.body,
  loader: { resolvePanel: async () => ({ mount }), useStyle: () => ({ dispose() {} }) },
  router: { navigate() {}, addLeaveGuard: () => ({ dispose() {} }) },
  fetchManifest: async () => ({ protocolVersion: 1, framework: { capabilities: { config: true } }, providers: [page()] }),
  memo: { get: (_: string, fallback: unknown) => fallback, set() {} },
  createSocket: () => { throw new Error('unused'); },
  wsUrl: (p: string) => p,
  onError: (err: unknown) => { throw err; },
});

it('refresh() replaces changed header badges and keeps the tabs, the mounted panel and the nav as they are', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  let online = '0 人';
  let mounts = 0;
  let navChanges = 0;
  const host = pageHost(root, () => ({
    id: 'world:demo', kind: 'world', label: 'Demo', availability: 'active',
    badges: [{ label: '在线', value: online, tone: 'plain' }],
    panels: [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }],
    client: { js: '/assets/demo.js' },
  }), () => { mounts++; });
  host.onNavChange(() => { navChanges++; });
  await host.load();
  await host.show('world:demo', 'one');
  expect(root.textContent).toContain('在线 0 人');
  const tabs = $('.providertabs', root);
  expect(navChanges).toBe(1);

  online = '2 人';
  await host.refresh();
  expect(root.textContent).toContain('在线 2 人');
  expect(root.textContent).not.toContain('在线 0 人');
  expect($('.providertabs', root)).toBe(tabs);
  expect(mounts).toBe(1);
  expect(navChanges).toBe(1);
  host.unmount();
});

it('refresh() redraws the header of a page that has no panel', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  let state = '待机';
  const host = pageHost(root, () => ({
    id: 'memory', kind: 'memory', label: 'Bare', availability: 'active',
    badges: [{ label: '状态', value: state, tone: 'plain' }],
  }));
  await host.load();
  await host.show('memory');
  expect(root.textContent).toContain('状态 待机');

  state = '运行中';
  await host.refresh();
  expect(root.textContent).toContain('状态 运行中');
  host.unmount();
});

it('saving a value in the configuration tab and restarting the World each refetch the header badges, and the field stays mounted', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  let pin = '';
  let starts = 1;
  vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const path = String(url);
    if (path.includes('/api/worlds/restart')) { starts++; return reply({ ok: true }); }
    if (path.includes('/api/config') && init?.method === 'POST') {
      pin = JSON.parse(String(init.body)).values['worlds.console.pin'];
      return reply({ result: 'saved' });
    }
    if (path.includes('/api/config')) {
      return reply({ groups: [{
        group: { id: 'world:console', owner: 'world:console', schema: { title: '控制台', properties: { 'worlds.console.pin': { type: 'string', title: '口令' } } } },
        values: { 'worlds.console.pin': pin },
      }] });
    }
    throw new Error('Unexpected request: ' + path);
  });
  const host = pageHost(root, () => ({
    id: 'world:console', kind: 'world', label: '控制台', availability: 'active',
    badges: [{ label: '口令', value: pin ? '已启用' : '未设置', tone: 'plain' }, { label: '启动', value: starts + ' 次', tone: 'plain' }],
    configGroups: ['world:console'],
  }));
  await host.load();
  await host.show('world:console', '~config');
  expect(root.textContent).toContain('口令 未设置');

  const input = $('.configrow input', root);
  input.value = '123456';
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(root.textContent).toContain('口令 已启用'));
  expect($('.configrow input', root)).toBe(input);

  $$('.actionbar button', root).find((button: Any) => button.textContent === WORLD.restartWorld).click();
  await vi.waitFor(() => $('.modal .primary').click());
  await vi.waitFor(() => expect(root.textContent).toContain('启动 2 次'));
  host.unmount();
});

it('sends one reload of the prefix however often its button is pressed, and frees the button when that fails', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  let sent = 0;
  let answer: (r: Response) => void = () => {};
  vi.stubGlobal('fetch', () => { sent++; return new Promise<Response>((resolve) => { answer = resolve; }); });
  const host = pageHost(root, () => ({ id: 'world:demo', kind: 'world', label: 'Demo', availability: 'active', prefixDrifted: true, panels: [{ id: 'one', title: 'One' }], client: { js: '/assets/demo.js' } }));
  await host.refresh();
  await host.show('world:demo');
  const button: Any = root.querySelector('.pagetitle-link');
  const agree = async () => { button.click(); await vi.waitFor(() => expect(document.querySelector('.confirm-card')).not.toBeNull()); (document.querySelector('.confirm-card .primary') as Any).click(); await new Promise((resolve) => setTimeout(resolve)); };
  await agree();
  expect([sent, button.disabled]).toEqual([1, true]);
  button.click();
  expect(document.querySelector('.confirm-card')).toBeNull();
  answer(new Response(JSON.stringify({ error: '没有会话' }), { status: 500 }));
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  expect(document.querySelector('.toast')!.textContent).toContain('没有会话');
  vi.unstubAllGlobals();
});
