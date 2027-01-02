/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { Router } from '../../src/web/client/core/router.ts';
import { WebUiPageHost } from '../../src/web/client/webui-pages/host.ts';
import { WebUiPageLoader } from '../../src/web/client/webui-pages/loader.ts';
import type { WebUiPanelContext } from '../../src/web/shared/client-panel.ts';
import { WEBUI_PROTOCOL_VERSION } from '../../src/web/shared/webui-protocol.ts';

afterEach(() => { vi.unstubAllGlobals(); });

const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

it('配置项与面板选路径时都带上所在的页:World 装在别的设备上时,服务端据此把选择框弹在那台设备上', async () => {
  const picked: unknown[] = [];
  const group = {
    id: 'g', owner: 'world:a',
    schema: { title: 'A', properties: { 'a.dir': { type: 'string', title: '目录', 'x-path': { kind: 'directory' } } } },
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/path-picker') picked.push(JSON.parse(String(init!.body)));
    return new Response(JSON.stringify(url === '/api/path-picker' ? { path: null } : { groups: [{ group, values: { 'a.dir': '' } }] }));
  });
  const root = document.createElement('div');
  document.body.replaceChildren(root);
  const host = new WebUiPageHost({
    doc: document, root, overlayHost: document.body,
    router: new Router({ win: window, confirmLeave: async () => true }),
    loader: new WebUiPageLoader({
      importModule: async () => ({ default: { panels: { one: { mount: (ctx: WebUiPanelContext) => { void ctx.pickPath({ kind: 'file' }); } } } } }),
      fetchText: async () => '', createStyle: () => ({ attach() {}, detach() {} }),
    }),
    fetchManifest: async () => ({
      protocolVersion: WEBUI_PROTOCOL_VERSION, framework: { capabilities: {} },
      providers: [{ id: 'world:a', kind: 'world', label: 'A', availability: 'active', configGroups: ['g'], panels: [{ id: 'one', title: '面板' }], client: { js: '/assets/a.a1b2c3.js' } }],
    }),
    memo: { get: (_key, fallback) => fallback, set: () => {} },
    createSocket: () => { throw new Error('这一页不开推送通道'); }, wsUrl: (path) => path,
    onError: (err) => { throw err; },
  });
  await host.load();
  await host.show('world:a', 'one'); await flush();
  await host.show('world:a', '~config'); await flush();
  root.querySelector<HTMLButtonElement>('.pathpick')!.click(); await flush();
  expect(picked).toEqual([{ kind: 'file', page: 'world:a' }, { kind: 'directory', title: '目录', page: 'world:a' }]);
  host.unmount();
});

it('World 页标题旁的按钮打开它自己的扩展详情，换页签时收起', async () => {
  const extension = { name: 'cortico-world-a', label: 'A', kind: 'world', version: '1.2.0', spec: '1.2.0', state: 'loaded', loaded: true, builtin: true, worldId: 'a', metadata: { displayName: 'A 扩展' } };
  vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(
    url === '/api/extensions' ? { dir: '', platform: 'win32', extensions: [extension] }
      : url.startsWith('/api/extensions/search') ? { hits: [], index: { tags: {} } } : {})));
  const root = document.createElement('div');
  document.body.replaceChildren(root);
  const router = new Router({ win: window, confirmLeave: async () => true });
  router.start();
  const page = (id: string) => ({ id, kind: 'world' as const, label: 'A', availability: 'active' as const, panels: [] });
  const host = new WebUiPageHost({
    doc: document, root, overlayHost: document.body, router,
    loader: new WebUiPageLoader({ importModule: async () => ({}), fetchText: async () => '', createStyle: () => ({ attach() {}, detach() {} }) }),
    fetchManifest: async () => ({ protocolVersion: WEBUI_PROTOCOL_VERSION, framework: { capabilities: { extensions: true } }, providers: [page('world:a'), page('world:b')] }) as never,
    memo: { get: (_key, fallback) => fallback, set: () => {} },
    createSocket: () => { throw new Error('这一页不开推送通道'); }, wsUrl: (path) => path,
    onError: (err) => { throw err; },
  });
  await host.load();
  await host.show('world:a');
  const open = () => root.querySelector<HTMLButtonElement>('.pagetitle-identity .iobtn')!.click();
  open();
  expect(root.hasAttribute('data-extension-detail')).toBe(true);
  await vi.waitFor(() => expect(root.querySelector('.world-page-detail')?.textContent).toContain('A 扩展'));
  root.querySelector<HTMLButtonElement>('.world-page-detail .back-button')!.click();
  await vi.waitFor(() => expect(root.hasAttribute('data-extension-detail')).toBe(false));
  await host.show('world:b');
  open();
  await vi.waitFor(() => expect(root.querySelector('.world-page-detail')?.textContent).toContain('未安装'));
  host.unmount();
  expect(root.hasAttribute('data-extension-detail')).toBe(false);
});
