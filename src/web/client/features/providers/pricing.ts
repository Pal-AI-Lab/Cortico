import type { WebUi } from '../../../shared/client-panel.ts';
import type { PriceDefinition } from '../../../../providers/pricebook.ts';
import type { PriceRule, PriceWindow } from '../../../../core/generation.ts';
import { LANGUAGE } from '../../core/language.ts';
import { S } from './strings.ts';

/**
 * Auto: the module's own price for the model, shown and not editable; nothing is saved.
 * Manual: the same table, its numbers editable: the rates outside every time window, then each window's.
 * A module with no price of its own gets the three usual rates and a currency to fill in.
 * Advanced: the full rules as JSON, starting from the module's own.
 * Each mode keeps what was entered in it; only the chosen one is written.
 */
export type PricingMode = 'auto' | 'manual' | 'advanced';
const MODES: readonly PricingMode[] = ['auto', 'manual', 'advanced'];

/** The rows of a table that names none of its own. */
const FORM_METERS = ['cachedInput', 'uncachedInput', 'output'];
/** The source written on pricing set in this editor. */
const OWN_SOURCE = 'webui';

/** Where a window applies, without its rates. */
type Hours = Omit<PriceWindow, 'rules' | 'inputBands' | 'serviceTiers'>;
/** What the manual form holds, as typed: one rate per meter outside every window, and for each set of windows charging the same. */
interface Manual { currency: string; meters: string[]; base: string[]; windows: Array<{ hours: Hours[]; rates: string[] }> }

const meterLabel = (meter: string): string => ({
  cachedInput: S.rateCached, uncachedInput: S.rateUncached, 'detail:fresh_input': S.rateUncached, output: S.rateOutput, 'detail:cache_write': S.rateCacheWrite,
} as Record<string, string>)[meter] ?? meter;
const text = (rate: number | undefined) => rate === undefined ? '' : String(rate);
const rateOf = (rules: readonly PriceRule[], meter: string) => rules.find((rule) => rule.meter === meter)?.perMillion;
const hoursOf = ({ rules: _rules, inputBands: _bands, serviceTiers: _tiers, ...hours }: PriceWindow): Hours => hours;

/** The table auto shows and manual starts from: the module's marginal price when it has one. */
function primary(defaults: readonly PriceDefinition[]): PriceDefinition | null {
  return defaults.filter((price) => price.basis === 'marginal').at(-1) ?? defaults.at(-1) ?? null;
}

/** The meters a table and its windows charge, in the order they first appear. */
function metersOf(price: PriceDefinition | null): string[] {
  if (!price) return FORM_METERS;
  return [...new Set([price.rules, ...(price.timeWindows ?? []).map((window) => window.rules)].flat().map((rule) => rule.meter))];
}

function manualOf(price: PriceDefinition | null): Manual {
  const meters = metersOf(price);
  const windows: Manual['windows'] = [];
  for (const window of price?.timeWindows ?? []) {
    const rates = meters.map((meter) => text(rateOf(window.rules, meter)));
    const same = windows.find((group) => group.rates.join() === rates.join());
    if (same) same.hours.push(hoursOf(window)); else windows.push({ hours: [hoursOf(window)], rates });
  }
  return { currency: price?.currency ?? '', meters, base: meters.map((meter) => text(price ? rateOf(price.rules, meter) : undefined)), windows };
}

/** Saved pricing the manual form can show: one table for every model, with plain rates in it and in its windows. */
function readManual(saved: unknown[]): Manual | null {
  if (saved.length !== 1) return null;
  const price = saved[0] as PriceDefinition;
  const plain = (table: { rules?: unknown; inputBands?: unknown; serviceTiers?: unknown }) => Array.isArray(table.rules) && table.inputBands === undefined && table.serviceTiers === undefined;
  if (!price || typeof price !== 'object' || price.models?.length !== 1 || price.models[0] !== '*' || price.basis !== 'marginal' || typeof price.currency !== 'string') return null;
  if (!plain(price) || !(price.timeWindows ?? []).every(plain)) return null;
  return manualOf(price);
}

function writeManual(manual: Manual): unknown[] {
  const rules = (rates: string[]) => manual.meters.flatMap((meter, i) => rates[i]?.trim() ? [{ meter, perMillion: Number(rates[i]) || 0 }] : []);
  if (![manual.base, ...manual.windows.map((window) => window.rates)].some((rates) => rates.some((rate) => rate.trim()))) return [];
  const windows = manual.windows.flatMap((group) => group.hours.map((hours) => ({ ...hours, rules: rules(group.rates) })));
  return [{ models: ['*'], currency: manual.currency.trim(), basis: 'marginal', source: OWN_SOURCE, rules: rules(manual.base), ...(windows.length ? { timeWindows: windows } : {}) }];
}

/** The mode saved pricing reads as. */
export function pricingModeOf(saved: unknown[]): PricingMode {
  return saved.length === 0 ? 'auto' : readManual(saved) ? 'manual' : 'advanced';
}

/**
 * Windows in the reader's own time, e.g. `周一–周五 09:00–12:00、14:00–18:00`. A window written in
 * UTC that crosses midnight here moves to the next or previous day.
 */
function windowHours(windows: readonly Hours[], language: string = LANGUAGE): string {
  const time = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const weekday = new Intl.DateTimeFormat(language, { weekday: 'short' });
  const list = (items: string[]) => new Intl.ListFormat(language, { style: 'narrow', type: 'conjunction' }).format(items);
  // 2026-01-04 is a Sunday, weekday 0
  const dayName = (day: number) => weekday.format(new Date(2026, 0, 4 + day));
  const groups = new Map<string, string[]>();
  for (const window of windows) {
    const utc = window.timezone === 'UTC';
    const at = (hhmm: string) => new Date(`2026-01-05T${hhmm.padStart(5, '0')}:00${utc ? 'Z' : ''}`);
    const from = at(window.from), to = at(window.to);
    const shift = from.getDate() - 5;
    const days = (window.weekdays ?? [0, 1, 2, 3, 4, 5, 6]).map((day) => (day + shift + 7) % 7).sort((a, b) => a - b);
    const contiguous = days.length > 2 && days.every((day, i) => !i || day === days[i - 1] + 1);
    const label = days.length === 7 ? '' : contiguous ? `${dayName(days[0])}–${dayName(days.at(-1)!)}` : list(days.map(dayName));
    const span = `${time.format(from)}–${time.format(to)}${utc ? '' : ` ${window.timezone}`}`;
    groups.set(label, [...(groups.get(label) ?? []), span]);
  }
  return list([...groups].map(([label, spans]) => `${label ? label + ' ' : ''}${list(spans)}`));
}

/** The rules auto applies, as advanced starts from them. */
const autoRules = (defaults: readonly PriceDefinition[]) => JSON.stringify(defaults.map((price) => ({ ...price, source: OWN_SOURCE })), null, 2);

export interface PricingOptions {
  /** The custom quotes the connection holds. */
  saved: unknown[];
  /** The module's own prices for the model and address the form holds now. */
  defaults(): readonly PriceDefinition[];
  /** Writes the chosen mode's custom quotes; none means the module's own prices apply. */
  apply(pricing: unknown[]): void;
  /** What each mode held when the editor was last open; `save` keeps it there. */
  draft: { mode?: string; manual?: string; advanced?: string; save(key: 'pricingMode' | 'pricingManual' | 'pricing', value: string): void };
  /** Shows an error in the settings window's popover beside `anchor`. */
  problem(anchor: Element, text: string): void;
  /** Shows the sheet: picking a mode opens a folded block. */
  reveal(): void;
}

/** The cost sheet: a mode switch (placed by the caller, next to the block's title), the rate rows and the full-rules JSON. */
export function pricingEditor(ui: WebUi, o: PricingOptions) {
  const body = ui.h('div', 'pricing-body');
  let mode: PricingMode = MODES.includes(o.draft.mode as PricingMode) ? (o.draft.mode as PricingMode) : pricingModeOf(o.saved);
  // manual and advanced follow the module's price until something is typed in them
  const saved = readManual(o.saved);
  let manual: Manual = (() => {
    try {
      const draft = o.draft.manual ? JSON.parse(o.draft.manual) as Manual : null;
      if (draft?.meters && draft.windows.every((group) => Array.isArray(group.hours))) return draft;
    } catch { /* a draft from an older page */ }
    return saved ?? manualOf(primary(o.defaults()));
  })();
  let manualTyped = o.draft.manual !== undefined || !!saved;
  let advancedTyped = o.draft.advanced !== undefined || mode === 'advanced';
  const raw = ui.textarea({ rows: 10, cls: 'mono', value: o.draft.advanced ?? (mode === 'advanced' ? JSON.stringify(o.saved, null, 2) : autoRules(o.defaults())) });
  raw.setAttribute('aria-label', S.pricingModes.advanced);
  const form = ui.h('div', 'pricing-form');
  const note = ui.msgline();
  body.append(form, note, raw);
  let currency: HTMLInputElement | null = null;

  /** The rules of the advanced box, or the message to show beside it. */
  function parseAdvanced(): { pricing: unknown[] } | { error: string } {
    try {
      const pricing: unknown = JSON.parse(raw.value.trim() || '[]');
      if (!Array.isArray(pricing)) throw new Error(S.jsonArray);
      raw.setAttribute('aria-invalid', 'false');
      return { pricing };
    } catch (error) {
      raw.setAttribute('aria-invalid', 'true');
      return { error: error instanceof SyntaxError ? `${S.jsonArray} ${error.message}` : String((error as Error).message ?? error) };
    }
  }
  const currencyMissing = () => mode === 'manual' && !manual.currency.trim() && writeManual(manual).length > 0;
  /** Writes what the chosen mode holds; the other modes' contents stay in the editor only. */
  function apply() {
    if (mode === 'auto') { o.apply([]); return; }
    if (mode === 'advanced') { const parsed = parseAdvanced(); if ('pricing' in parsed) o.apply(parsed.pricing); return; }
    currency?.setAttribute('aria-invalid', String(currencyMissing()));
    o.apply(currencyMissing() ? [] : writeManual(manual));
  }
  const keepManual = () => { manualTyped = true; o.draft.save('pricingManual', JSON.stringify(manual)); apply(); };
  function rateRow(label: string, value: string, edit: ((value: string) => void) | null) {
    const input = ui.input({ type: 'number', value });
    input.min = '0'; input.step = 'any'; input.setAttribute('aria-label', label); input.disabled = !edit;
    if (edit) input.addEventListener('input', () => edit(input.value));
    return ui.field(label, input);
  }
  /** Draws the rows of the chosen mode: the rates outside every window, then each window's, one under another. */
  function paint() {
    const price = primary(o.defaults());
    const auto = mode === 'auto';
    if (!manualTyped) manual = manualOf(price);
    if (!advancedTyped) raw.value = autoRules(o.defaults());
    const shown = auto ? manualOf(price) : manual;
    form.replaceChildren();
    form.hidden = mode === 'advanced';
    raw.hidden = mode !== 'advanced';
    const field = ui.input({ value: shown.currency });
    field.setAttribute('aria-label', S.currencyField); field.disabled = auto;
    field.addEventListener('input', () => { manual.currency = field.value; keepManual(); });
    field.addEventListener('change', () => { if (currencyMissing()) o.problem(field, S.currencyRequired); });
    currency = field;
    form.append(ui.field(S.currencyField, field));
    const caption = (words: string) => form.append(ui.h('div', 'connection-caption', words));
    const rows = (values: string[]) => shown.meters.forEach((meter, i) => form.append(rateRow(meterLabel(meter), values[i] ?? '',
      auto ? null : (value) => { values[i] = value; keepManual(); })));
    if (shown.windows.length) caption(S.otherHours);
    rows(shown.base);
    for (const group of shown.windows) { caption(windowHours(group.hours)); rows(group.rates); }
    const band = auto ? price?.inputBands?.[0]?.from : undefined;
    note.textContent = auto && !price ? S.noBuiltin : band ? S.longPrompt(band) : '';
    note.hidden = !note.textContent;
  }
  raw.addEventListener('input', () => { advancedTyped = true; o.draft.save('pricing', raw.value); apply(); });
  raw.addEventListener('change', () => { const parsed = parseAdvanced(); if ('error' in parsed) o.problem(raw, parsed.error); });
  const modes = ui.segmented(MODES.map((value) => ({ value, label: S.pricingModes[value] })), {
    value: mode, size: 'sm',
    onSelect: (value) => { mode = value as PricingMode; o.draft.save('pricingMode', mode); o.reveal(); paint(); apply(); },
  });
  modes.el.classList.add('pricing-modes');
  modes.el.setAttribute('aria-label', S.pricingTitle);
  paint();
  // a draft written before may differ from the saved pricing: write the mode it was left in
  if (o.draft.mode !== undefined || o.draft.manual !== undefined || o.draft.advanced !== undefined) apply();
  return {
    body,
    modes: modes.el,
    /** The module's prices changed with the model or the address: auto, and the modes nothing was typed in, show the new ones. */
    refresh: () => { paint(); if (mode !== 'advanced' || !advancedTyped) apply(); },
    /** The first problem in the sheet, with the control it belongs to. */
    validate: (): { el: HTMLElement; message: string } | null => {
      if (currencyMissing() && currency) return { el: currency, message: S.currencyRequired };
      if (mode !== 'advanced') return null;
      const parsed = parseAdvanced();
      return 'error' in parsed ? { el: raw, message: parsed.error } : null;
    },
  };
}
