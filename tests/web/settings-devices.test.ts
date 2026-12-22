/** @vitest-environment jsdom */
/** 设置页的「其他设备」,对着一份在内存里的 `/api/link`。文案在模块加载时按语言取,所以先设好语言再 import。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LinkHubView, LinkStateView } from '../../src/web/client/core/link.ts';

localStorage.setItem('cortico.webui.language', 'zh');
const { createWebUi } = await import('../../src/web/client/ui/index.ts');
const { Lifecycle } = await import('../../src/web/client/core/lifecycle.ts');
const { Router } = await import('../../src/web/client/core/router.ts');
const { mountDevices } = await import('../../src/web/client/features/settings/devices.ts');

const hub = (id: string, device: string, worlds: string[] = []): LinkHubView =>
  ({ id, device, app: { id: 'pocket', name: '手机 App', version: '1.0' }, pairedAt: '2026-12-01T00:00:00.000Z', worlds, connected: worlds.length > 0 });

let server: LinkStateView;
let calls: string[];
/** 扣住的 `GET /api/link`:回应的内容在发出时定下,放行时才送到。 */
let held: Array<() => void> | null;
let settingsError: string | null;
let shown: boolean;
let lifecycle: InstanceType<typeof Lifecycle>;
let root: HTMLElement;

const reads = (): number => calls.filter((call) => call === 'GET /api/link').length;
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
/** 等到下一次轮询的回应也处理完。 */
const poll = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(3000); await flush(); };
const button = (text: string, from: ParentNode = document): HTMLButtonElement =>
  [...from.querySelectorAll('button')].find((item) => item.textContent === text)!;
const codeShown = (): string | undefined => root.querySelector('.device-code')?.textContent ?? undefined;

function respond(method: string, url: string, body: Record<string, unknown>): { status?: number; body: unknown } {
  if (url === '/api/link') return { body: server };
  if (url === '/api/worlds') return { body: { worlds: [{ id: 'pocket', label: '随身手机' }] } };
  if (url === '/api/link/settings') {
    if (settingsError) return { status: 400, body: { error: settingsError } };
    server = { ...server, enabled: body.enabled === true, listening: body.enabled === true, pairing: false };
    return { body: server };
  }
  if (url === '/api/link/code') {
    server = { ...server, pairing: true };
    return { body: { code: '012345', expiresAt: new Date(Date.now() + 600_000).toISOString(), addresses: server.addresses, uri: `cortico-link://${server.addresses[0]}?core=c&code=012345` } };
  }
  const removed = /^\/api\/link\/hubs\/([^/]+)\/remove$/.exec(url);
  if (removed && method === 'POST') { server = { ...server, hubs: server.hubs.filter((item) => item.id !== removed[1]) }; return { body: { ok: true } }; }
  throw new Error(`没有这条路由: ${method} ${url}`);
}

beforeEach(() => {
  vi.useFakeTimers();
  server = { enabled: true, port: 17790, listening: true, addresses: ['192.168.1.5:17790'], pairing: false, hubs: [hub('h1', '小米 17', ['pocket'])], worlds: [] };
  calls = []; held = null; settingsError = null; shown = true;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push(`${method} ${url}`);
    const { status = 200, body } = respond(method, url, init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {});
    const text = JSON.stringify(body);
    if (held && url === '/api/link') await new Promise<void>((resolve) => { held!.push(resolve); });
    return new Response(text, { status });
  });
  lifecycle = new Lifecycle((err) => { throw err; });
  root = document.createElement('div');
  document.body.replaceChildren(root);
  const ui = createWebUi({ memo: { get: (_key, fallback) => fallback, set: () => {} }, overlayHost: document.body, signal: lifecycle.signal, doc: document });
  mountDevices({
    root, ui, lifecycle, signal: lifecycle.signal, capabilities: { worlds: true, link: true },
    route: { segments: ['settings'], query: {}, raw: '/settings' },
    router: new Router({ win: window, confirmLeave: async () => true }),
    onError: (err) => { throw err; },
  }, () => shown);
});
afterEach(() => { lifecycle.dispose(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('配对码一直显示到有设备用掉它,随后收起并点名那台设备', async () => {
  await flush();
  button('生成配对码').click(); await flush();
  expect(codeShown()).toBe('012345');
  expect(root.querySelector('svg.qrcode')).not.toBeNull();
  await poll();
  expect(codeShown()).toBe('012345');
  server = { ...server, pairing: false, hubs: [...server.hubs, hub('h2', '客厅的平板')] };
  await poll();
  expect(codeShown()).toBeUndefined();
  expect(document.querySelector('.toast')!.textContent).toContain('客厅的平板');
  expect(root.querySelector('.device-list')!.textContent).toContain('客厅的平板');
});

it('生成配对码之前发出的读取回来得晚,不会把新的码收起来', async () => {
  await flush();
  held = [];
  // 与上一次读到的不同,才会交给页面
  server = { ...server, hubs: [{ ...server.hubs[0]!, connected: false }] };
  await poll();
  expect(held).toHaveLength(1);
  button('生成配对码').click(); await flush();
  held.forEach((release) => release()); held = null;
  await flush();
  expect(codeShown()).toBe('012345');
});

it('码没被用掉就失效时收起并说明;页面隐藏期间过期的,回来后也收起', async () => {
  await flush();
  button('生成配对码').click(); await flush();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const before = reads();
  server = { ...server, pairing: false };
  await poll();
  expect(reads()).toBe(before);
  hidden.mockRestore();
  await poll();
  expect(codeShown()).toBeUndefined();
  expect(root.textContent).toContain('配对码已失效');
});

it('选着设置页别的分区时不轮询', async () => {
  await flush();
  shown = false;
  const before = reads();
  await poll(); await poll();
  expect(reads()).toBe(before);
});

it('移除设备先确认,写明会一起拿掉的 World;取消时什么也不发', async () => {
  await flush(); await flush();
  button('移除').click(); await flush();
  expect(document.querySelector('.modal')!.textContent).toContain('随身手机');
  button('取消').click(); await flush();
  expect(calls.some((call) => call.endsWith('/remove'))).toBe(false);
  button('移除').click(); await flush();
  button('仍要继续').click(); await flush();
  expect(calls).toContain('POST /api/link/hubs/h1/remove');
  expect(root.querySelector('.device-list')!.textContent).toContain('还没有配对过的设备');
});

it('端口打不开时开关弹回去,并显示原因', async () => {
  server = { ...server, enabled: false, listening: false };
  await poll();
  const toggle = root.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  expect(toggle.checked).toBe(false);
  expect(root.querySelector('.device-list')!.closest('[hidden]')).not.toBeNull();
  settingsError = 'listen EADDRINUSE';
  toggle.click(); await flush();
  expect(toggle.checked).toBe(false);
  expect(toggle.disabled).toBe(false);
  expect(root.querySelector('[role=alert]')!.textContent).toContain('EADDRINUSE');
});
