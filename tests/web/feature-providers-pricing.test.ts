import { afterEach, describe, expect, it } from 'vitest';

const UI = '../../src/web/client/ui/index.ts';
const PRICING = '../../src/web/client/features/providers/pricing.ts';
const JSDOM_MODULE = 'jsdom';
// Browser code is independently checked by tsconfig.web.json.
type Any = any;
const { createWebUi } = (await import(UI)) as Any;
const { pricingEditor, pricingModeOf } = (await import(PRICING)) as Any;
const { JSDOM } = (await import(JSDOM_MODULE)) as Any;
const doc = new JSDOM('<!doctype html><body></body>').window.document as Any;

let cleanup: () => void = () => {};
afterEach(() => cleanup());

const PEAK = { from: '01:30', to: '04:00', timezone: 'UTC', weekdays: [1, 2, 3, 4, 5] };
/** A module price with a cheaper rate outside its peak hours. */
const MODULE_PRICE = {
  models: ['*'], currency: 'CNY', basis: 'marginal', source: 'module',
  rules: [{ meter: 'uncachedInput', perMillion: 2 }, { meter: 'output', perMillion: 8 }],
  timeWindows: [{ ...PEAK, rules: [{ meter: 'uncachedInput', perMillion: 4 }, { meter: 'output', perMillion: 16 }] }],
};

/** Mounts the editor on `saved` pricing and the module's `defaults`; records every pricing list it writes. */
function mount(saved: unknown[], defaults: unknown[] = [], draft: Record<string, string> = {}) {
  const controller = new doc.defaultView.AbortController();
  const ui = createWebUi({
    memo: { get: (_key: string, fallback: unknown) => fallback, set: () => {} },
    overlayHost: doc.body, signal: controller.signal, doc,
  });
  const applied: Any[] = [], problems: string[] = [], kept: Record<string, string> = { ...draft };
  const editor = pricingEditor(ui, {
    saved, defaults: () => defaults, apply: (pricing: unknown[]) => applied.push(pricing),
    draft: { mode: kept.pricingMode, manual: kept.pricingManual, advanced: kept.pricing, save: (key: string, value: string) => { kept[key] = value; } },
    problem: (_anchor: unknown, text: string) => problems.push(text), reveal: () => {},
  });
  const root = doc.createElement('div');
  root.append(editor.modes, editor.body);
  doc.body.append(root);
  cleanup = () => { controller.abort(); root.remove(); };
  return { root: root as Any, editor, applied, problems, kept };
}
const byLabel = (root: Any, label: string) => root.querySelector(`[aria-label="${label}"]`);
const pick = (root: Any, label: string) => [...root.querySelectorAll('.pricing-modes button')].find((button: Any) => button.textContent === label).click();
function type(element: Any, value: string) {
  element.value = value;
  element.dispatchEvent(new doc.defaultView.Event('input'));
}
const RATES = ['缓存命中 / 百万 token', '未缓存输入 / 百万 token', '输出 / 百万 token'];

describe('报价的三种模式', () => {
  it('保存的报价决定一开始的模式:没有是自动,一条 * 边际规则是手动,其余是高级', () => {
    expect(pricingModeOf([])).toBe('auto');
    expect(pricingModeOf([{ models: ['*'], currency: 'USD', basis: 'marginal', source: 'webui', rules: [] }])).toBe('manual');
    expect(pricingModeOf([{ models: ['gpt'], currency: 'USD', basis: 'marginal', source: 'webui', rules: [] }])).toBe('advanced');
  });

  it('自动显示模块的价格、不能改、什么都不写;各时段各占一组', () => {
    const view = mount([], [MODULE_PRICE]);
    expect(byLabel(view.root, '币种').value).toBe('CNY');
    expect(byLabel(view.root, '币种').disabled).toBe(true);
    const rates = [...view.root.querySelectorAll('.pricing-form input[type="number"]')].map((input: Any) => input.value);
    expect(rates).toEqual(['2', '8', '4', '16']);
    expect([...view.root.querySelectorAll('.connection-caption')].map((caption: Any) => caption.textContent)[0]).toBe('其他时段');
    expect(view.applied).toEqual([]);
  });

  it('模块没有价格时自动说明只记 token', () => {
    const view = mount([]);
    expect(view.root.textContent).toContain('这个模型没有内置价格');
  });

  it('手动从模块价格起改,改一格连同时段一起写成一条 * 边际规则', () => {
    const view = mount([], [MODULE_PRICE]);
    pick(view.root, '手动');
    type(view.root.querySelectorAll('.pricing-form input[type="number"]')[1], '9');
    expect(view.applied.at(-1)).toEqual([{
      models: ['*'], currency: 'CNY', basis: 'marginal', source: 'webui',
      rules: [{ meter: 'uncachedInput', perMillion: 2 }, { meter: 'output', perMillion: 9 }],
      timeWindows: [{ ...PEAK, rules: [{ meter: 'uncachedInput', perMillion: 4 }, { meter: 'output', perMillion: 16 }] }],
    }]);
  });

  it('没有模块价格时手动是三格加币种;填了单价没填币种不写,校验指向币种', () => {
    const view = mount([]);
    pick(view.root, '手动');
    expect(RATES.map((label) => byLabel(view.root, label).value)).toEqual(['', '', '']);
    type(byLabel(view.root, '输出 / 百万 token'), '15');
    expect(view.applied.at(-1)).toEqual([]);
    expect(view.editor.validate()?.el).toBe(byLabel(view.root, '币种'));
    type(byLabel(view.root, '币种'), 'USD');
    expect(view.editor.validate()).toBeNull();
    expect(view.applied.at(-1)).toEqual([{ models: ['*'], currency: 'USD', basis: 'marginal', source: 'webui', rules: [{ meter: 'output', perMillion: 15 }] }]);
  });

  it('高级从模块价格的 JSON 起改;写坏时校验指向它,不写', () => {
    const view = mount([], [MODULE_PRICE]);
    pick(view.root, '高级');
    const raw = byLabel(view.root, '高级');
    expect(JSON.parse(raw.value)[0]).toMatchObject({ currency: 'CNY', source: 'webui' });
    const before = view.applied.length;
    type(raw, '{');
    expect(view.applied.length).toBe(before);
    expect(view.editor.validate()?.el).toBe(raw);
    type(raw, '[]');
    expect(view.applied.at(-1)).toEqual([]);
  });

  it('切换模式不清掉别的模式里填过的内容,只写选中的那个', () => {
    const view = mount([]);
    pick(view.root, '手动');
    type(byLabel(view.root, '币种'), 'USD'); type(byLabel(view.root, '输出 / 百万 token'), '15');
    pick(view.root, '自动');
    expect(view.applied.at(-1)).toEqual([]);
    pick(view.root, '手动');
    expect(byLabel(view.root, '输出 / 百万 token').value).toBe('15');
    expect(view.applied.at(-1)[0].currency).toBe('USD');
    expect(view.kept.pricingMode).toBe('manual');
  });
});
