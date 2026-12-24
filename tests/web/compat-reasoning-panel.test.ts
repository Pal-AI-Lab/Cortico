/** Reasoning group of an openai-responses-compat endpoint: which fields each replay form shows, what a change writes, and where the probe's result goes. */
import { expect, it } from 'vitest';
import { compatWebUi } from '../../src/providers/openai-responses-compat/webui/server.ts';
import { readLayout } from '../../src/providers/webui/layout.ts';
import { LANGUAGES } from '../../src/core/language.ts';

const UI = '../../src/web/client/ui/index.ts';
const PANEL = '../../src/providers/openai-responses-compat/webui/reasoning-panel.ts';
const JSDOM_MODULE = 'jsdom';
type Any = any;
const { JSDOM } = (await import(JSDOM_MODULE)) as Any;
const doc = new JSDOM('<!doctype html><body></body>').window.document as Any;
const { createWebUi } = await import(UI) as Any;
const { reasoningPanel } = await import(PANEL) as Any;

const REPLAY = '思维链回传方式', SEND = '补填思维链', TEXT = '补填的内容';

const DETECTED = { verdict: 'plaintext', bare: { ok: false, status: 400, error: 'x' }, withReasoning: { ok: true, status: 200, reasoning: 'none' } };

/** The panel over the module's real `state`; `detect` stands in for the probe. */
async function mount(options: Record<string, unknown>, detect: () => Any = () => ({})) {
  const entry: Any = { kind: 'openai-responses-compat', baseUrl: 'https://api.test', options: { ...options }, spec: { model: 'm', thinking: true } };
  const server = compatWebUi({ language: 'zh', entries: () => [{ name: 'cloud', entry }], instance: () => { throw new Error('unused'); }, save: () => {} });
  const controller = new doc.defaultView.AbortController();
  const root = doc.createElement('div'); doc.body.append(root);
  const notices: Any[] = [];
  const ui = createWebUi({ memo: { get: (_: string, fallback: unknown) => fallback, set: () => {} }, signal: controller.signal, overlayHost: doc.body, doc });
  await reasoningPanel.mount({
    ui, root, language: 'zh', signal: controller.signal, scope: { instance: 'cloud' },
    invoke: async (method: string, args: unknown[]) => (method === 'detect' ? detect() : server.invoke!('reasoning', method, args)),
    setConfig: async (_: string, values: Record<string, unknown>) => { for (const [path, value] of Object.entries(values)) entry.options[path.split('.').at(-1)!] = value; return ''; },
    notice: (anchor: Any, text: string, tone: string) => notices.push({ anchor: anchor.textContent, text, tone }),
  });
  const control = (label: string) => root.querySelector(`[aria-label="${label}"]`);
  return {
    root, entry, notices, control,
    shown: () => [REPLAY, SEND, TEXT].filter((label) => !control(label).closest('[hidden]')),
    set: (label: string, value: string, event = 'change') => { const el = control(label); el.value = value; el.dispatchEvent(new doc.defaultView.Event(event)); },
    test: async () => { root.querySelector('button').click(); await new Promise((done) => setTimeout(done)); },
  };
}

it('加密只显示回传方式;明文多出补填;关掉补填就没有内容可写', async () => {
  const p = await mount({});
  expect(p.shown()).toEqual([REPLAY]);
  p.set(REPLAY, 'plaintext');
  expect(p.shown()).toEqual([REPLAY, SEND, TEXT]);
  p.set(SEND, 'false');
  expect(p.shown()).toEqual([REPLAY, SEND]);
  expect(p.entry.options).toEqual({ reasoningReplay: 'plaintext', sendSyntheticReasoning: false });
  p.set(SEND, 'true');
  p.set(TEXT, ' 接到事件 ', 'input');
  expect(p.entry.options).toEqual({ reasoningReplay: 'plaintext', sendSyntheticReasoning: true, syntheticReasoningText: '接到事件' });
  expect(p.notices).toEqual([]);
});

it('探测测出结果:换上测出的方式,成功弹在按钮旁', async () => {
  const p = await mount({}, () => DETECTED);
  await p.test();
  expect(p.entry.options).toEqual({ reasoningReplay: 'plaintext' });
  expect(p.control(REPLAY).value).toBe('plaintext');
  expect(p.shown()).toEqual([REPLAY, SEND, TEXT]);
  expect(p.notices).toEqual([{ anchor: '测一下', text: '已设为「明文」，保存后生效', tone: 'ok' }]);
});

it('探测时改了别的设置:结果照样写进去,改动保留,期间按钮不能再按', async () => {
  let finish!: (result: Any) => void;
  const p = await mount({}, () => new Promise((done) => { finish = done; }));
  const button = p.root.querySelector('button');
  button.click();
  expect(button.disabled).toBe(true);
  p.set(REPLAY, 'plaintext');
  p.set(SEND, 'false');
  p.set(REPLAY, 'encrypted');
  finish(DETECTED);
  await new Promise((done) => setTimeout(done));
  expect(p.entry.options).toEqual({ reasoningReplay: 'plaintext', sendSyntheticReasoning: false });
  expect(p.control(REPLAY).value).toBe('plaintext');
  expect(p.root.querySelector('button')).toBe(button);
  expect(button.disabled).toBe(false);
});

it('探测判不出或失败:原因弹在按钮旁,设置不动,按钮可以再按', async () => {
  const unknown = await mount({}, () => ({ verdict: null, bare: { ok: false, status: 401, error: 'no key' } }));
  await unknown.test();
  expect(unknown.notices).toEqual([{ anchor: '测一下', text: '判断不出，设置没有改。不带思维链：被拒 401：no key；带明文思维链：未测', tone: 'bad' }]);
  expect(unknown.entry.options).toEqual({});
  const failed = await mount({}, () => { throw new Error('先选模型'); });
  await failed.test();
  expect(failed.notices).toEqual([{ anchor: '测一下', text: '先选模型', tone: 'bad' }]);
  expect(failed.root.querySelector('button').disabled).toBe(false);
});

it('分组在每种语言里都完整下发', () => {
  for (const language of LANGUAGES) {
    const ui = compatWebUi({ language, entries: () => [], instance: () => { throw new Error('unused'); }, save: () => {} });
    const { layout, problems } = readLayout(ui.layout, ui.panels!);
    expect(problems).toEqual([]);
    expect(layout!.map((group) => group.id)).toEqual(['connection', 'model', 'reasoning', 'pricing', 'advanced']);
  }
});
