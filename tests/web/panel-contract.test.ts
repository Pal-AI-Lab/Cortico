// @vitest-environment jsdom
/** 面板契约里宿主负责的几件事:样式的作用范围、页头插槽、宿主页签、明暗、居中弹窗。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Any = any;
const { WebUiPageHost } = (await import('../../src/web/client/webui-pages/host.ts')) as Any;
const { scopeExtensionCss } = (await import('../../src/web/client/core/scope-css.ts')) as Any;
const { createWebUi } = (await import('../../src/web/client/ui/index.ts')) as Any;

const $ = (sel: string, from: ParentNode = document): Any => from.querySelector(sel);
const $$ = (sel: string, from: ParentNode = document): Any[] => [...from.querySelectorAll(sel)];
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
});
afterEach(() => {
  document.body.replaceChildren();
  delete document.documentElement.dataset.colorMode;
  vi.unstubAllGlobals();
});

function open(page: Any, panels: Record<string, (ctx: Any) => Any>) {
  const root = document.createElement('div');
  document.body.append(root);
  const used: string[] = [];
  const errors: unknown[] = [];
  const host = new WebUiPageHost({
    doc: document, root, overlayHost: document.body,
    loader: {
      resolvePanel: async (_page: string, id: string) => {
        if (!panels[id]) throw new Error('no panel ' + id);
        return { mount: panels[id] };
      },
      useStyle: (id: string) => { used.push(id); return { dispose: () => { used.splice(used.indexOf(id), 1); } }; },
    },
    router: { navigate() {}, addLeaveGuard: () => ({ dispose() {} }) },
    fetchManifest: async () => ({ protocolVersion: 1, framework: { capabilities: { config: true } }, providers: [page()] }),
    memo: { get: (_: string, fallback: unknown) => fallback, set() {} },
    createSocket: () => { throw new Error('unused'); },
    wsUrl: (p: string) => p,
    onError: (err: unknown) => { errors.push(err); },
  });
  return { root, host, used, errors };
}
const demo = (over: Any = {}) => () => ({
  id: 'world:demo', kind: 'world', label: 'Demo', availability: 'active', client: { js: '/assets/demo.js', css: '/assets/demo.css' },
  panels: [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }], ...over,
});
const text = (value: string) => (ctx: Any) => { ctx.root.append(ctx.ui.h('span', 'own', value)); };

describe('扩展样式的作用范围', () => {
  it('样式规则进 @scope，动画与字体留在外层，@import 丢弃；字符串和注释里的括号不算', () => {
    const { css, droppedImports } = scopeExtensionCss(
      '@import url(x.css);\n/* } */ .a::after { content: "}"; }\n@media (width > 1px) { .b { color: red; } }\n@keyframes spin { to { rotate: 1turn; } }\n@layer base, late;\n@font-face { font-family: X; }',
      'world:demo',
    );
    expect(droppedImports).toBe(1);
    const [outer, inner] = css.split('@scope ([data-ext-page="world:demo"]) to ([data-host-view]) {');
    expect(outer).toContain('@keyframes spin');
    expect(outer).toContain('@font-face');
    expect(outer).toContain('@layer base, late;');
    expect(outer).not.toContain('.a');
    expect(inner).toContain('content: "}"');
    expect(inner).toContain('@media (width > 1px)');
    expect(css).not.toContain('@import');
  });

  it('只有扩展面板的根和它打开的浮层带页面标记，页头和宿主页签不带；离开这一页样式撤下', async () => {
    const { root, host, used } = open(demo({ configGroups: ['world:demo'] }), {
      one: (ctx) => { ctx.root.append('panel'); void ctx.ui.confirm({ title: 'Sure?' }); }, two: text('two'),
    });
    await host.load();
    await host.show('world:demo', 'one');
    expect($$('[data-ext-page="world:demo"]').map((el) => el.className)).toEqual(['panelslot', 'modal']);
    expect(used).toEqual(['world:demo']);

    await host.show('world:demo', '~config');
    expect($('[data-ext-page]')).toBeNull();
    expect(used).toEqual(['world:demo']);
    expect($('.providerchrome', root)).not.toBeNull();

    host.unmount();
    expect(used).toEqual([]);
  });

  it('面板挂不上时，错误卡不归扩展样式管', async () => {
    const { root, host } = open(demo(), { two: text('two') });
    await host.load();
    await host.show('world:demo', 'one');
    expect(root.textContent).toContain('no panel one');
    expect($('[data-ext-page]')).toBeNull();
  });
});

describe('页头插槽', () => {
  const panels = [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }, { id: 'tools', title: 'Tools', slot: 'header' }];

  it('排在标题行最后，换页签和重画页头时留着同一个面板，离开这一页才卸载', async () => {
    let link = 'Docs';
    let mounts = 0;
    let disposed = 0;
    const { root, host } = open(() => demo({ panels, links: [{ label: link, url: '/x' }] })(), {
      one: text('one'), two: text('two'),
      tools: (ctx) => { mounts++; ctx.root.append(ctx.ui.button('Tidy')); return { dispose: () => { disposed++; } }; },
    });
    await host.load();
    await host.show('world:demo', 'one');
    await flush();
    const button = $('.pagetitle-slot button', root);
    expect(button.textContent).toBe('Tidy');
    expect($('.pagetitle-row', root).lastElementChild.className).toBe('pagetitle-slot');
    expect($$('.pagetab', root).map((tab) => tab.textContent)).toEqual(['One', 'Two']);

    await host.show('world:demo', 'two');
    link = 'Guide';
    await host.refresh();
    expect($('.pagetitle-link', root).textContent).toBe('Guide');
    expect($('.pagetitle-slot button', root)).toBe(button);
    expect([mounts, disposed]).toEqual([1, 0]);

    host.unmount();
    expect(disposed).toBe(1);
  });

  it('里面的面板挂不上时槽位留空，页头其余部分和页签照常', async () => {
    const { root, host, errors } = open(demo({ panels }), { one: text('one'), two: text('two') });
    await host.load();
    await host.show('world:demo', 'one');
    await flush();
    expect($('.pagetitle-slot', root).textContent).toBe('');
    expect($('.pagetitle', root).textContent).toBe('Demo');
    expect($('.own', root).textContent).toBe('one');
    expect(errors).toHaveLength(1);
  });
});

it('宿主页签排在扩展页签之后，名字不取提示词文档的标题', async () => {
  const { root, host } = open(demo({
    prompts: [{ key: 'worlds.demo.envPrompt', title: '模型自动化' }], configGroups: ['world:demo'], storageParts: [{ owner: 'world:demo', key: 'x' }],
  }), { one: text('one'), two: text('two') });
  await host.load();
  await host.show('world:demo', 'one');
  expect($$('.pagetab', root).map((tab) => tab.textContent)).toEqual(['One', 'Two', '配置', '环境提示词', '数据清理']);
});

it('ctx.colorMode 给出当前明暗，切换时通知一次，面板卸载后不再通知', async () => {
  document.documentElement.dataset.colorMode = 'light';
  let ctx: Any;
  const seen: string[] = [];
  const { host } = open(demo(), { one: (own) => { ctx = own; own.colorMode.onChange((mode: string) => seen.push(mode)); }, two: text('two') });
  await host.load();
  await host.show('world:demo', 'one');
  expect(ctx.colorMode.value).toBe('light');
  document.documentElement.dataset.colorMode = 'light';
  await flush();
  document.documentElement.dataset.colorMode = 'dark';
  await flush();
  expect(ctx.colorMode.value).toBe('dark');
  expect(seen).toEqual(['dark']);
  await host.show('world:demo', 'two');
  document.documentElement.dataset.colorMode = 'light';
  await flush();
  expect(seen).toEqual(['dark']);
});

describe('ui.dialog', () => {
  const key = (name: string, target: EventTarget = document, over: KeyboardEventInit = {}) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...over }));
  function setup() {
    const life = new AbortController();
    const ui = createWebUi({ memo: { get: (_: string, fallback: unknown) => fallback, set() {} }, overlayHost: document.body, signal: life.signal, page: 'world:demo' });
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const body = document.createElement('div');
    const field = document.createElement('input');
    body.append(field);
    const save = ui.button('Save');
    return { life, ui, opener, body, field, save };
  }

  it('焦点进到内容里，Tab 在弹窗里绕圈，关闭后回到原处', () => {
    const { ui, opener, body, field, save } = setup();
    const onClose = vi.fn();
    const handle = ui.dialog({ title: 'Edit', body, actions: [save], onClose });
    expect(document.activeElement).toBe(field);
    save.focus();
    key('Tab', save);
    const close = $('.dialog-card .modalhead button');
    expect(document.activeElement).toBe(close);
    key('Tab', close, { shiftKey: true });
    expect(document.activeElement).toBe(save);
    handle.dispose();
    handle.dispose();
    expect($('.modal')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('叠着确认框时 Esc 只关最上面那层；控件自己用掉的 Esc 不关', async () => {
    const { ui, body, field } = setup();
    ui.dialog({ title: 'Edit', body });
    const answer = ui.confirm({ title: 'Drop changes?' });
    key('Escape');
    await expect(answer).resolves.toBe(false);
    expect($$('.modal')).toHaveLength(1);
    field.addEventListener('keydown', (event) => event.preventDefault(), { once: true });
    key('Escape', field);
    expect($$('.modal')).toHaveLength(1);
    key('Escape');
    expect($$('.modal')).toHaveLength(0);
  });

  it('锁着时 Esc、遮罩和关闭按钮都不关，dispose 和面板卸载照常关', () => {
    const { life, ui, body } = setup();
    const handle = ui.dialog({ title: 'Working', body });
    handle.setLocked(true);
    key('Escape');
    $('.modal').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    $('.dialog-card .modalhead button').click();
    expect($('.modal')).not.toBeNull();
    life.abort();
    expect($('.modal')).toBeNull();
    ui.dialog({ title: 'Late', body }).dispose();
    expect($('.modal')).toBeNull();
  });
});
