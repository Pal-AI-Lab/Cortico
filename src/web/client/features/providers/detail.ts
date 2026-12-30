import { joined } from '../../core/punctuation.ts';
import { errText } from '../../ui/errors.ts';
import { connectionTest } from '../../ui/connection-test.ts';
import { actionProblem } from '../../ui/problem.ts';
import type { FeatureContext } from '../feature.ts';
import { get, post } from '../../core/api.ts';
import { Lifecycle } from '../../core/lifecycle.ts';
import { configField, type ConfigGroup } from '../config/view.ts';
import { validateProviderName } from '../../../../providers/name.ts';
import { leavesOrigin, originOf } from '../../../../providers/origin.ts';
import { connectionPath, type Detail, type Editing, type ListedModel, type Module } from './types.ts';
import { pricingEditor } from './pricing.ts';
import { measureReflow } from '../../core/motion.ts';
import type { Disposable } from '../../../shared/client-panel.ts';
import type { PriceDefinition } from '../../../../providers/pricebook.ts';
import type { ConnectionField } from '../../../shared/webui-protocol.ts';
import { layoutOf, type Group } from './layout.ts';
import { S } from './strings.ts';

export interface DetailController { dispose(): void; }
interface Options {
  ctx: FeatureContext; root: HTMLElement; modules: Module[]; saved: Detail | null; draft: Editing | null;
  /** Shown under the type while installed or removed provider types wait for a restart. */
  restartNotice?: HTMLElement;
  /** Every edit; `dirty` is false when the form again equals the saved connection. */
  changed(editing: Editing, invalid: boolean, dirty: boolean): void;
  /** What was `sent` is saved; `select` opens it. */
  onSaved(saved: Detail, sent: Editing, select: boolean): Promise<void>; cancelled(): Promise<void>;
}
type Check = () => { el: HTMLElement; message: string } | null;
type Spec = NonNullable<Detail['entry']['spec']>;
type Property = NonNullable<ConfigGroup['schema']['properties']>[string];
type Schema = ReadonlyMap<string, Property>;
const sameEntry = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** What a save would write; `raw` only carries field text and never reaches the server. */
export const snapshot = (editing: Editing) => JSON.stringify({ name: editing.name, entry: editing.entry, secretValue: editing.secretValue, moveSecret: editing.moveSecret });
/** Numbers the model inputs' suggestion lists, whose ids must be unique in the document. */
let modelLists = 0;

/**
 * One connection's editor, drawn from the module's layout: its groups in order, each with the
 * framework fields, the module's own fields and its panels it places. Panels are mounted with their
 * edits staged into `editing`.
 */
export async function mountDetail(options: Options): Promise<DetailController> {
  const { ctx, root, saved, modules } = options;
  const { ui } = ctx;
  const lifecycle = new Lifecycle(ctx.onError);
  const opts = { signal: lifecycle.signal };
  // as the server has it, before the form fills in defaults
  const savedEntry = saved ? structuredClone(saved.entry) : undefined;
  const persisted: Editing | null = saved ? { original: saved.name, name: saved.name, entry: saved.entry, revision: saved.revision, base: savedEntry, secretValue: '', raw: {} } : null;
  const editing: Editing = structuredClone(options.draft ?? persisted!);
  // a kept draft whose revision moved only outside the fields (a key) takes the new one
  if (saved && editing.revision !== saved.revision && editing.base && sameEntry(editing.base, savedEntry)) editing.revision = saved.revision;
  editing.entry.spec ??= { model: '', thinking: false };
  if (persisted) (persisted.entry.spec ??= { model: '', thinking: false });
  const dirty = () => !persisted || snapshot(editing) !== snapshot(persisted);
  const problem = actionProblem(ui, root.ownerDocument, lifecycle.signal);
  const tested = connectionTest(ui, root.ownerDocument, lifecycle.signal);
  const form = ui.h('div');
  root.append(form);
  /** Each field's check: null when valid, else the control the error popover points at and its message. */
  const errors = new Map<string, Check>();
  let rendering = 0;
  let saving = false;
  const panelHandles: Disposable[] = [];
  let panelHost: ReturnType<NonNullable<FeatureContext['webUiPageHost']>> | null = null;
  /** The model field's way of showing a spec a module panel changed. */
  let syncSpec: (() => void) | null = null;
  /** The address the stored key belongs to; null when no key is in the endpoint's file. */
  const keyAddress = saved ? (saved.secretConfigured === 'file' ? saved.entry.baseUrl : null) : editing.copyFrom?.keyAddress ?? null;
  const keyMoves = () => keyAddress !== null && leavesOrigin(keyAddress, editing.entry.baseUrl);
  /** The key field's way of following the address. */
  let syncKey: (() => void) | null = null;
  /** The cost field's way of showing the module's price of the model and address the form now holds. */
  let refreshPrices: (() => void) | null = null;
  /** The module's own prices for what the form holds, read again when the model or the address changes. */
  let defaultPrices: PriceDefinition[] = [];
  let pricesTimer: ReturnType<typeof setTimeout> | undefined;
  const loadPrices = () => post<{ prices: PriceDefinition[] }>('/api/provider-modules/prices', { entry: editing.entry }, opts).then(reply => reply.prices, () => []);
  const pricesChanged = () => {
    clearTimeout(pricesTimer);
    if (!refreshPrices) return;
    pricesTimer = setTimeout(() => void loadPrices().then(prices => { if (lifecycle.disposed) return; defaultPrices = prices; refreshPrices?.(); }), 300);
  };
  /** The choices the person has not set, which show the module's default for the address the form holds. */
  const unsetChoices = new Map<string, HTMLSelectElement>();
  let defaultsTimer: ReturnType<typeof setTimeout> | undefined;
  const defaultsChanged = () => {
    clearTimeout(defaultsTimer);
    if (!unsetChoices.size) return;
    defaultsTimer = setTimeout(() => void post<ConfigGroup[]>('/api/provider-modules/config', { name: identity, entry: editing.entry }, opts).then(groups => {
      if (lifecycle.disposed) return;
      const properties = Object.assign({}, ...groups.map(group => group.schema.properties ?? {})) as Record<string, { default?: unknown }>;
      for (const [path, select] of unsetChoices) {
        const value = properties[prefix + 'options.' + path]?.default;
        if (entryPath(`options.${path}`).get() === undefined && value !== undefined) select.value = String(value);
      }
    }, () => {}), 300);
  };
  /** Catalog notes and the context field, filled from the model list wherever the layout puts them. */
  let contextInput: HTMLInputElement | null = null;
  let windowNote: HTMLElement | null = null;
  let outputNote: HTMLElement | null = null;
  let listedModels: ListedModel[] = [];
  /** A saved connection shows the discard button only while the form differs from what is saved. */
  let cancel: HTMLButtonElement | null = null;
  let saveButton: HTMLButtonElement | null = null;
  /** What a test depends on: the prices, which the module may fill in later, are no part of it. */
  const testable = () => snapshot({ ...editing, entry: { ...editing.entry, pricing: undefined } });
  /** The form as the last test's result speaks of it. */
  let shown = testable();
  const change = () => {
    const now = testable();
    if (now !== shown) { shown = now; tested.clear(); }
    if (cancel) cancel.hidden = !!saved && !dirty();
    options.changed(editing, !!form.querySelector('[aria-invalid="true"]'), dirty());
  };
  const run = (work: () => Promise<unknown>, source?: HTMLElement) => {
    void work().catch(error => { if (!lifecycle.disposed) problem(source, errText(error)); });
  };
  /** Preview name for an unsaved connection; the server resolves secrets by it. */
  const identity = saved?.name ?? 'draft';
  const prefix = `providers.${identity}.`;
  /** The probe, the model list and the module's panels run on what the form holds, key included, before anything is saved. */
  const keyBody = () => ({ ...(editing.secretValue ? { secretValue: editing.secretValue } : {}), ...(editing.moveSecret ? { moveSecret: true } : {}) });
  const copied = () => (!saved && editing.copyFrom && !editing.secretValue ? { copyFrom: { name: editing.copyFrom.name, revision: editing.copyFrom.revision } } : {});
  const draftBody = () => ({ entry: editing.entry, ...keyBody(), ...copied() });
  const disposePanels = () => { for (const handle of panelHandles.splice(0)) handle.dispose(); };
  /** Marks a control by its message; the popover opens when the person leaves the control. */
  function checked(key: string, el: HTMLElement, validate: () => string | null) {
    const check: Check = () => { const message = validate(); el.setAttribute('aria-invalid', String(!!message)); return message ? { el, message } : null; };
    errors.set(key, check);
    el.addEventListener('change', () => { const failed = check(); if (failed) problem(failed.el, failed.message); }, opts);
    return check;
  }
  function field(body: HTMLElement, key: string, label: string, value: string, set: (value: string) => void, validate?: (value: string) => string | null, type = 'text') {
    const input = ui.input({ value, type: type as 'text' }); input.setAttribute('aria-label', label);
    const row = ui.h('div', 'connection-field'); row.append(ui.field(label + (['name', 'baseUrl'].includes(key) ? ' *' : ''), input)); body.append(row);
    const check = checked(key, input, () => validate?.(input.value) ?? null);
    input.addEventListener('input', () => { set(input.value); check(); change(); }, opts);
    return input;
  }
  function jsonField(body: HTMLElement, key: string, label: string, value: unknown, set: (value: unknown) => void) {
    const input = ui.textarea({ rows: 4, value: editing.raw[key] ?? (value === undefined ? '' : JSON.stringify(value, null, 2)), cls: 'mono' });
    input.setAttribute('aria-label', label);
    body.append(ui.field(label, input));
    const check = checked(key, input, () => {
      try {
        const parsed: unknown = input.value.trim() ? JSON.parse(input.value) : undefined;
        if (parsed !== undefined && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error();
        set(parsed); return null;
      } catch { return S.jsonObject; }
    });
    if (editing.raw[key] !== undefined) check();
    input.addEventListener('input', () => { editing.raw[key] = input.value; check(); change(); }, opts);
  }
  /** A group's folding sheet; the title sits in a heading the cost modes can join. */
  function sheet(box: HTMLElement, group: Group) {
    const card = ui.foldSheet('connection-' + group.id, { title: group.title, desc: group.description, defaultOpen: group.defaultOpen ?? true });
    card.el.classList.add('connection-section');
    const header = card.el.querySelector('summary');
    const title = header?.querySelector('h3');
    if (header && title) {
      const heading = ui.h('div', 'connection-step-heading');
      heading.append(title);
      if (card.desc) heading.append(card.desc);
      header.prepend(heading);
    }
    box.append(card.el); return card.body;
  }
  /** Reads a dotted path under the entry; writes create the objects on the way. */
  const entryPath = (suffix: string) => {
    const parts = suffix.split('.');
    return {
      get: () => parts.reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], editing.entry),
      set: (value: unknown) => {
        let target = editing.entry as unknown as Record<string, unknown>;
        for (const part of parts.slice(0, -1)) target = (target[part] ??= {}) as Record<string, unknown>;
        if (value === undefined) delete target[parts.at(-1)!]; else target[parts.at(-1)!] = value;
      },
    };
  };
  function noteCatalog() {
    const listed = listedModels.find(item => item.id === editing.entry.spec?.model);
    if (windowNote) windowNote.textContent = listedModels.length && !listed?.contextWindow ? S.catalogNoWindow : '';
    if (outputNote) outputNote.textContent = listed?.maxOutputTokens ? S.catalogMaxOutput(listed.maxOutputTokens) : '';
  }
  /** The model may stay empty: the connection is saved and needs setup until it has one. */
  function modelField(body: HTMLElement, spec: Spec) {
    const modelInput = field(body, 'model', S.model, spec.model, value => { spec.model = value; });
    // fetched ids are the input's suggestions; any other id can still be typed
    const suggestions = ui.h('datalist'); suggestions.id = `connection-models-${++modelLists}`;
    modelInput.setAttribute('list', suggestions.id);
    modelInput.addEventListener('input', pricesChanged, opts);
    modelInput.addEventListener('change', () => {
      const listed = listedModels.find(item => item.id === modelInput.value);
      if (listed?.contextWindow) { spec.contextWindow = listed.contextWindow; delete editing.raw.contextWindow; if (contextInput) contextInput.value = String(listed.contextWindow); errors.get('contextWindow')?.(); }
      if (listed?.inputImages !== undefined) { editing.entry.multimodal = listed.inputImages; syncImages?.(); }
      change();
      noteCatalog();
    }, opts);
    const fetch = ui.button(S.fetchModels, { onClick: () => void (async () => {
      fetch.disabled = true;
      try { const result = await post<{ models: ListedModel[] }>(connectionPath(identity) + '/models', draftBody(), opts);
        if (lifecycle.disposed) return;
        listedModels = result.models;
        suggestions.replaceChildren(...listedModels.map(item => Object.assign(ui.h('option', null, item.displayName ?? item.id), { value: item.id })));
        noteCatalog();
        if (!listedModels.length) { problem(fetch, S.noModels); return; }
        // the shared dropdown opens a field's suggestions on a click
        modelInput.focus(); modelInput.click();
      } catch (error) {
        if (!lifecycle.disposed) problem(fetch, errText(error));
      } finally { fetch.disabled = false; }
    })() });
    const modelRow = modelInput.closest('.connection-field')!;
    modelRow.classList.add('connection-model-row'); modelRow.append(fetch, suggestions);
    syncSpec = () => { modelInput.value = spec.model; errors.get('model')?.(); if (contextInput && spec.contextWindow !== undefined) contextInput.value = String(spec.contextWindow); errors.get('contextWindow')?.(); noteCatalog(); };
  }
  let syncImages: (() => void) | null = null;
  function numberField(body: HTMLElement, name: 'temperature' | 'maxTokens' | 'contextWindow', spec: Spec) {
    const label = { temperature: S.temperature, maxTokens: S.maxTokens, contextWindow: S.context }[name];
    const input = field(body, name, label, editing.raw[name] ?? String(spec[name] ?? ''), value => {
      editing.raw[name] = value; if (!value) delete spec[name]; else spec[name] = Number(value);
    }, value => {
      if (!value) return null;
      const number = Number(value);
      if (!Number.isFinite(number) || !(name === 'temperature' ? number >= 0 && number <= 2 : Number.isInteger(number) && number > 0)) return S.invalidNumber;
      return name === 'contextWindow' && spec.maxTokens !== undefined && number <= spec.maxTokens ? S.contextAboveOutput : null;
    }, 'number');
    if (name === 'contextWindow') { contextInput = input; windowNote = ui.msgline(); body.append(windowNote); }
    if (name === 'maxTokens') {
      outputNote = ui.msgline(); body.append(outputNote);
      input.addEventListener('input', () => { errors.get('contextWindow')?.(); change(); }, opts);
    }
  }
  function pricingField(body: HTMLElement, box: HTMLElement) {
    const fold = box.querySelector('details');
    const prices = pricingEditor(ui, {
      saved: editing.entry.pricing ?? [], defaults: () => defaultPrices,
      apply: pricing => {
        // no custom quote is written as the saved entry wrote it, so going back to auto leaves nothing changed
        if (pricing.length || persisted?.entry.pricing) editing.entry.pricing = pricing as Detail['entry']['pricing']; else delete editing.entry.pricing;
        change();
      },
      draft: { mode: editing.raw.pricingMode, manual: editing.raw.pricingManual, advanced: editing.raw.pricing, save: (key, value) => { editing.raw[key] = value; } },
      problem, reveal: () => { if (fold) fold.open = true; },
    });
    box.querySelector('.connection-step-heading')?.append(prices.modes);
    body.append(prices.body);
    refreshPrices = prices.refresh;
    errors.set('pricing', prices.validate);
  }
  /** A framework field by its layout name. */
  function frameworkField(body: HTMLElement, box: HTMLElement, name: ConnectionField, module: Module, spec: Spec, framework: Schema) {
    switch (name) {
      case 'baseUrl':
        field(body, 'baseUrl', S.url, editing.entry.baseUrl, value => {
          // the choice to send the stored key was made for the origin the form held then
          if (originOf(value) !== originOf(editing.entry.baseUrl)) delete editing.moveSecret;
          editing.entry.baseUrl = value; syncKey?.(); pricesChanged(); defaultsChanged();
        }, value => {
          try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? null : S.required; } catch { return S.required; }
        });
        return;
      case 'key': {
        const key = field(body, 'key', S.key, editing.secretValue, value => { editing.secretValue = value; syncKey?.(); }, value => !value && keyMoves() && !editing.moveSecret ? S.required : null, 'password');
        const keep = ui.checkbox(S.keepKey, { checked: editing.moveSecret, onChange: on => { if (on) editing.moveSecret = true; else delete editing.moveSecret; syncKey?.(); errors.get('key')?.(); change(); } });
        const moved = ui.h('div', 'connection-key-moved'); moved.append(ui.h('p', 'tdesc', S.keyMoved), keep.el); body.append(moved);
        syncKey = () => {
          const moves = keyMoves();
          moved.hidden = !moves || !!editing.secretValue;
          keep.setChecked(editing.moveSecret === true);
          if (!moves) key.setAttribute('aria-invalid', 'false');
          key.placeholder = saved && saved.secretConfigured !== 'none' && (!moves || editing.moveSecret) ? '••••••••' : S.keyEmpty;
        };
        syncKey();
        return;
      }
      case 'secret':
        field(body, 'secret', S.secret, editing.entry.secret ?? '', value => { if (value) editing.entry.secret = value; else delete editing.entry.secret; });
        return;
      case 'model': modelField(body, spec); return;
      case 'reasoning': {
        const tiers = module.reasoningTiers;
        if (!tiers.length) {
          field(body, 'reasoning', S.reasoning, !spec.thinking ? 'none' : spec.reasoningEffort ?? '', value => {
            spec.thinking = value !== 'none'; if (value && value !== 'none') spec.reasoningEffort = value; else delete spec.reasoningEffort;
          });
          return;
        }
        const select = ui.select({ value: tiers.find(tier => tier.thinking === spec.thinking && tier.effort === spec.reasoningEffort)?.id ?? '', options: tiers.map(tier => ({ value: tier.id, label: tier.label })), onChange: value => {
          const tier = tiers.find(tier => tier.id === value)!; spec.thinking = tier.thinking;
          if (tier.effort) spec.reasoningEffort = tier.effort; else delete spec.reasoningEffort; change();
        } });
        select.setAttribute('aria-label', S.reasoning); body.append(ui.field(S.reasoning, select));
        return;
      }
      case 'serviceTier': {
        if (!module.serviceTiers.length) return;
        const select = ui.select({ value: editing.entry.serviceTier ?? '', options: [{ value: '', label: '—' }, ...module.serviceTiers.map(tier => ({ value: tier.id, label: tier.label }))], onChange: value => { editing.entry.serviceTier = value; change(); } });
        select.setAttribute('aria-label', S.tier); body.append(ui.field(S.tier, select));
        return;
      }
      case 'multimodal': {
        const images = ui.select({ value: String(editing.entry.multimodal === true), options: [{ value: 'true', label: S.yes }, { value: 'false', label: S.no }],
          onChange: value => { editing.entry.multimodal = value === 'true'; change(); } });
        images.setAttribute('aria-label', S.images); body.append(ui.field(S.images, images));
        syncImages = () => { images.value = String(editing.entry.multimodal === true); };
        return;
      }
      case 'temperature': case 'maxTokens': case 'contextWindow': numberField(body, name, spec); return;
      case 'pricing': pricingField(body, box); return;
      // declared by the framework's own configuration: seconds on screen, milliseconds in the entry
      case 'maxRetryAfterMs': { const property = framework.get(name); if (property) configOption(body, name, entryPath(name), property); return; }
    }
  }
  /** One of the module's own fields, `options.<path>` as its configuration declares it. An unset choice shows the module's default. */
  function optionField(body: HTMLElement, path: string, schema: Schema) {
    const property = schema.get(path);
    if (!property) return;
    const at = entryPath(`options.${path}`);
    const label = property.title ?? path;
    if (property.type === 'object') { jsonField(body, prefix + 'options.' + path, label, at.get(), at.set); return; }
    if (Array.isArray(property.enum)) {
      // a choice with no default the module states keeps an empty entry, so an unset one is not shown as the first value
      const options = property.enum.map((value: unknown) => ({ value: String(value), label: String(value) }));
      const select = ui.select({ value: String(at.get() ?? property.default ?? ''), options: property.default === undefined ? [{ value: '', label: '—' }, ...options] : options,
        onChange: value => { at.set(value || undefined); if (value) unsetChoices.delete(path); change(); } });
      if (at.get() === undefined) unsetChoices.set(path, select);
      select.setAttribute('aria-label', label);
      body.append(ui.field(label, select));
      return;
    }
    configOption(body, path, at, property);
  }
  /** A field drawn as the settings page draws its declaration; a nullable number left blank leaves the key out. */
  function configOption(body: HTMLElement, path: string, at: ReturnType<typeof entryPath>, property: Property) {
    const label = property.title ?? path, unit = property['x-suffix'];
    const control = configField(ui, property, at.get(), () => { if (control.read) { at.set(control.read() ?? undefined); change(); } }, lifecycle.signal, undefined, problem);
    control.node.setAttribute('aria-label', label);
    body.append(ui.field(label + (unit ? ` (${unit})` : ''), control.node));
    if (property.description) body.append(ui.h('p', 'tdesc', property.description));
  }
  /** The probe sends one request with what the form holds; an address, when the form has one, and a model must be there first. */
  async function test(button: HTMLButtonElement) {
    const model = form.querySelector<HTMLInputElement>('.connection-model-row input');
    const failed = errors.get('baseUrl')?.() ?? errors.get('key')?.() ?? (model && !model.value.trim() ? { el: model, message: S.required } : null);
    if (failed) { const fold = failed.el.closest('details'); if (fold) fold.open = true; failed.el.focus(); problem(failed.el, failed.message); return; }
    await tested.run(button, async () => {
      const result = await post<{ ok: boolean; status: number | null; elapsedMs: number; model?: string; error?: string; hint?: string }>(connectionPath(identity) + '/test', draftBody(), opts);
      return { ok: result.ok, ms: Math.round(result.elapsedMs), why: result.ok ? null : result.hint ?? result.error ?? '', detail: joined(`HTTP ${result.status ?? '—'}`, result.model) };
    });
  }
  /** Each group by its type and id: after a type change the old groups leave and the new ones come in, as the lists do. */
  const stepKey = (el: HTMLElement) => el.dataset.step;
  async function render(animate = false) {
    const gen = ++rendering;
    const selectedModule = modules.find(module => module.id === editing.entry.kind);
    // read before anything is taken down, so the old groups stay until the new ones replace them
    const [groups, prices] = selectedModule ? await Promise.all([
      post<ConfigGroup[]>('/api/provider-modules/config', { name: identity, entry: editing.entry }, opts),
      // a module whose editor has no cost field has no prices to show
      layoutOf(selectedModule, new Map()).some(group => group.items.some(item => 'field' in item && item.field === 'pricing')) ? loadPrices() : [],
    ]) : [[], []];
    if (gen !== rendering || lifecycle.disposed) return;
    defaultPrices = prices;
    const reflow = animate ? measureReflow(form, '.connection-step', stepKey) : null;
    disposePanels(); unsetChoices.clear(); syncKey = null; syncSpec = null; syncImages = null; refreshPrices = null; contextInput = windowNote = outputNote = null;
    errors.clear(); form.replaceChildren();
    const identityCard = ui.sheet({ title: S.basic }); identityCard.el.classList.add('connection-identity'); form.append(identityCard.el);
    const basic = identityCard.body;
    field(basic, 'name', S.name, editing.name, value => { editing.name = value; }, value => value === saved?.name ? null : validateProviderName(value) ? S.nameHint : null)
      .placeholder = S.newName;
    if (saved) {
      const module = ui.input({ value: selectedModule?.title ?? editing.entry.kind });
      module.readOnly = true;
      module.setAttribute('aria-label', S.module); module.classList.add('connection-module-readonly');
      const moduleField = ui.field(S.module, module);
      moduleField.querySelector('.fieldlabel')?.append(ui.h('span', 'connection-label-note', S.fixedModule));
      basic.append(moduleField);
    }
    else {
      const select = ui.select({ value: editing.entry.kind, options: [{ value: '', label: S.chooseModule }, ...modules.map(module => ({ value: module.id, label: module.title }))],
        onChange: kind => {
          const module = modules.find(module => module.id === kind);
          // a new connection takes images unless the person says otherwise
          editing.entry = { kind, baseUrl: module?.defaultBaseUrl ?? '', multimodal: true, spec: { model: '', thinking: module?.reasoningTiers[0]?.thinking ?? true, ...(module?.reasoningTiers[0]?.effort ? { reasoningEffort: module.reasoningTiers[0].effort } : {}) } };
          editing.raw = {}; change(); run(() => render(true));
        } });
      // the empty choice is a placeholder: once a type is chosen it cannot be chosen again
      select.options[0]!.disabled = true;
      select.setAttribute('aria-label', S.module);
      basic.append(ui.field(S.module + ' *', select));
      errors.set('module', () => { select.setAttribute('aria-invalid', String(!editing.entry.kind)); return editing.entry.kind ? null : { el: select, message: S.chooseModule }; });
    }
    if (options.restartNotice) basic.append(options.restartNotice);
    const spec = editing.entry.spec ??= { model: '', thinking: false };
    // at the right end of the pinned row; discard comes in left of the probe, so the probe and save never move
    const actions = ui.h('div', 'connection-actions');
    cancel = ui.button(S.cancel, { onClick: () => run(() => options.cancelled()) });
    cancel.hidden = !!saved && !dirty();
    // why the saved connection is not usable, in the server's words
    const reason = ui.h('span', 'connection-reason inline-status', saved?.readiness.reason);
    actions.append(reason, tested.status, ui.h('span', 'grow'), cancel);
    if (selectedModule) { const probe = ui.button(S.test, { onClick: () => run(() => test(probe), probe) }); actions.append(probe); }
    saveButton = ui.button(S.save, { variant: 'primary', onClick: ev => run(() => save(ev.currentTarget as HTMLElement), ev.currentTarget as HTMLElement) });
    actions.append(saveButton);
    form.append(actions);
    if (!selectedModule) { reflow?.play(); return; }
    const flow = ui.h('div', 'connection-flow');
    identityCard.el.after(flow);
    // the module's own fields, by their path under `options.`; the framework's, by their name
    const under = (start: string, all: ConfigGroup[]): Schema => new Map(all.flatMap(group => Object.entries(group.schema.properties ?? {}))
      .filter(([path]) => path.startsWith(start)).map(([path, property]) => [path.slice(start.length), property]));
    const framework = groups.filter(group => group.id.endsWith('.connection'));
    const schema = under(prefix + 'options.', groups.filter(group => !framework.includes(group)));
    const own = under(prefix, framework);
    const pending: Array<{ panel: string; host: HTMLElement }> = [];
    for (const group of layoutOf(selectedModule, schema)) {
      const box = ui.h('div', 'connection-step'); box.dataset.step = `${editing.entry.kind}:${group.id}`; flow.append(box);
      const body = sheet(box, group);
      for (const item of group.items) {
        if ('caption' in item) body.append(ui.h('div', 'connection-caption', item.caption));
        else if ('field' in item) frameworkField(body, box, item.field, selectedModule, spec, own);
        else if ('option' in item) optionField(body, item.option, schema);
        else { const host = ui.h('div'); body.append(host); pending.push({ panel: item.panel, host }); }
      }
    }
    errors.get('contextWindow')?.();
    noteCatalog();
    reflow?.play();
    if (!pending.length || !ctx.webUiPageHost) return;
    panelHost ??= ctx.webUiPageHost({ root: ui.h('div'), route: () => ['providers', saved?.name ?? ''] });
    await panelHost.load();
    if (gen !== rendering || lifecycle.disposed) return;
    for (const { panel, host } of pending) {
      const handle = await panelHost.mountConnection(`llm:${editing.entry.kind}`, panel, host, { instance: identity }, context => ({
        ...context,
        setConfig: async (_id, values) => {
          for (const [path, value] of Object.entries(values)) {
            if (!path.startsWith(prefix)) throw new Error('Foreign connection field');
            entryPath(path.slice(prefix.length)).set(value);
          }
          change(); return S.unsaved;
        },
        saveConnection: () => save(saveButton ?? host),
        notice: problem,
        invoke: async <T>(method: string, args?: unknown[]): Promise<T> => {
          const before = JSON.stringify(editing.entry);
          const reply = await post<{ result: T; entry: Detail['entry'] }>('/api/provider-modules/preview', { name: identity, ...draftBody(), panel: context.panelId, method, args }, opts);
          if (before === JSON.stringify(editing.entry) && JSON.stringify(reply.entry) !== before) {
            if (reply.entry.spec) Object.assign(spec, reply.entry.spec);
            editing.entry = { ...reply.entry, spec }; syncSpec?.(); change();
          }
          return reply.result;
        },
        refresh: async () => {},
      }));
      if (gen !== rendering || lifecycle.disposed) { handle.dispose(); return; }
      panelHandles.push(handle);
    }
  }
  async function save(source: HTMLElement, select = true): Promise<boolean> {
    if (saving) return false;
    const failed = [...errors.values()].map(check => check()).filter(failure => failure !== null); change();
    if (failed.length) {
      for (const { el } of failed) { const fold = el.closest('details'); if (fold) fold.open = true; }
      // the first in the form's order, the one the person meets scrolling down
      const first = failed.reduce((a, b) => a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_PRECEDING ? b : a);
      first.el.focus(); problem(first.el, first.message); return false;
    }
    saving = true;
    // Goes on when the editor is left meanwhile, so what the server saved does not stay a draft here.
    const send = () => post<Detail>(saved ? connectionPath(saved.name) + '/save' : '/api/providers', { name: editing.name, entry: editing.entry, expectedRevision: editing.revision, copyFrom: editing.copyFrom, ...keyBody() });
    try {
      let result: Detail, sent = structuredClone(editing);
      try { result = await send(); } catch (error) {
        if (lifecycle.disposed) throw error;
        // refused because the saved connection moved on since this edit began
        const current = saved ? await get<Detail>(connectionPath(saved.name), opts).catch(() => null) : null;
        if (!current || lifecycle.disposed || current.revision === editing.revision) throw error;
        if (!(editing.base && sameEntry(editing.base, current.entry)) && !await ui.confirm({ title: S.changedElsewhere, body: S.overwrite })) return false;
        editing.revision = current.revision; editing.base = current.entry; change();
        sent = structuredClone(editing);
        result = await send();
      }
      await options.onSaved(result, sent, select && !lifecycle.disposed); return true;
    } catch (error) { if (!lifecycle.disposed) problem(source, errText(error)); return false; }
    finally { saving = false; }
  }
  const dispose = () => { clearTimeout(pricesTimer); clearTimeout(defaultsTimer); lifecycle.dispose(); disposePanels(); panelHost?.unmount(); };
  try { await render(); change(); }
  catch (error) { dispose(); throw error; }
  return { dispose };
}
