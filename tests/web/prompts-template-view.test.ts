// @vitest-environment jsdom
/** A World page's own prompt templates (`features/prompts/template-view.ts`). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { createTemplateView } from '../../src/web/client/features/prompts/template-view.ts';
import { S } from '../../src/web/client/features/prompts/strings.ts';
import { createWebUi } from '../../src/web/client/ui/index.ts';
import { Lifecycle } from '../../src/web/client/core/lifecycle.ts';

type Any = any;
let docs: Any[], writes: Any[], life: Lifecycle;
const json = (body: Any, status = 200) => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  writes = [];
  docs = ['one', 'two'].map((key) => ({ key, title: key, role: 'envPrompt', content: `${key} line\r\nnext`, revision: '1', origin: 'deployment' }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Range.prototype.getClientRects = (() => []) as Any;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  vi.stubGlobal('fetch', async (path: string, options: Any) => {
    if (options.method === 'GET') return json({ prompts: docs });
    const body = JSON.parse(options.body), doc = docs.find((d) => d.key === body.key);
    writes.push([path, body]);
    if (path.endsWith('/reset')) { doc.content = 'shipped'; doc.origin = 'module'; doc.revision = '9'; return json({ result: 'reset' }); }
    doc.content = body.content; doc.revision = '2';
    return json({ revision: doc.revision });
  });
});
afterEach(() => { life.dispose(); document.body.replaceChildren(); vi.unstubAllGlobals(); });

async function mount() {
  life = new Lifecycle((error: Any) => { throw error; });
  const ui = createWebUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_: Any, fallback: Any) => fallback, set() {} } });
  let guard = (): string | null => null;
  const view = createTemplateView({ ui, lifecycle: life, signal: life.signal, keys: ['one', 'two'], onError: (error) => { throw error; }, addLeaveGuard: (fn) => { guard = fn; return { dispose() {} }; } });
  document.body.append(view.el);
  await view.load();
  const editors = () => [...view.el.querySelectorAll<HTMLElement>('.cm-editor')].map((el) => EditorView.findFromDOM(el)!);
  const press = (label: string, at = 0) => [...view.el.querySelectorAll('button')].filter((el) => el.textContent === label)[at].click();
  return { editors, press, unsaved: () => guard() };
}

it('does not count a template stored with CRLF line ends as edited', async () => {
  const { editors, unsaved } = await mount();
  editors()[0].dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' });
  expect(unsaved()).not.toBe(null);
  editors()[0].dispatch({ changes: { from: 0, to: 1 }, userEvent: 'delete' });
  expect(unsaved()).toBe(null);
});

it('restoring one template to its default keeps the unsaved edits of the others', async () => {
  const { editors, press, unsaved } = await mount();
  editors()[1].dispatch({ changes: { from: 0, insert: 'unsaved ' }, userEvent: 'input.type' });
  press(S.resetToWorld);
  await vi.waitFor(() => expect(document.querySelector('.confirm-card')).not.toBe(null));
  [...document.querySelectorAll('.confirm-card button')].at(-1)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await vi.waitFor(() => expect(editors()[0].state.doc.toString()).toContain('shipped'));
  expect(editors()[1].state.doc.toString()).toContain('unsaved two line');
  expect(unsaved()).not.toBe(null);
});
