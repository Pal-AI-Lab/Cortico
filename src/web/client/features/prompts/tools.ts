/**
 * What the 系统提示词 page and a World's own templates page have in common around the editor: the toolbar (undo,
 * revert, save, clearing the conversation, applying the prompt to it) and the variables of one template. Each page adds
 * its own buttons and lays the parts out.
 */
import { noted } from '../../core/punctuation.ts';
import { errText } from '../../ui/errors.ts';
import type { WebUi } from '../../../shared/client-panel.ts';
import { get, post } from '../../core/api.ts';
import { WebUiInvokeError } from '../../../shared/client-panel.ts';
import { icon, type WebUiIconName } from '../../ui/icons.ts';
import { labelled } from '../../ui/sheet.ts';
import { dismissable, placeNear } from '../../ui/popover.ts';
import type { actionProblem } from '../../ui/problem.ts';
import { createPrefixEditor, references, VARIABLE_DRAG_TYPE } from './editor.ts';
import { S } from './strings.ts';
import { fitVariableChips, variablePopup } from './variables.ts';
import type { PromptDoc, PromptVar } from './view.ts';

type Editor = ReturnType<typeof createPrefixEditor>;
type Problem = ReturnType<typeof actionProblem>;

/**
 * Saves a template. When it was changed elsewhere since `revision`, asks whether to write over that; null when the person
 * leaves the edit unsaved.
 */
export async function savePrompt(ui: WebUi, doc: Pick<PromptDoc, 'key' | 'title'>, content: string, revision: string | undefined, signal: AbortSignal): Promise<{ revision?: string } | null> {
  const send = async (baseRevision: string | undefined): Promise<{ revision?: string }> => {
    const out = await post<{ error?: string; revision?: string } | null>('/api/prompts', { key: doc.key, content, baseRevision }, { signal });
    if (out?.error) throw new Error(out.error);
    return out ?? {};
  };
  try { return await send(revision); }
  catch (error) {
    if (!(error instanceof WebUiInvokeError) || error.status !== 409) throw error;
    const { prompts } = await get<{ prompts: PromptDoc[] }>('/api/prompts', { signal });
    const current = prompts.find((other) => other.key === doc.key);
    if (!current || current.revision === revision) throw error;
    if (!await ui.confirm({ title: S.conflictTitle(doc.title), body: S.conflictBody })) return null;
    return send(current.revision);
  }
}

export interface PromptToolbar {
  el: HTMLElement;
  /** `mark` is drawn before the words. */
  say(text: string, mark?: WebUiIconName): void;
  /** Saves, unless the conversation is under way with the prompt. */
  save(): void;
  /** Sets which buttons work, from what the page reports. */
  controls(): void;
  /** Ctrl/⌘ with S saves, with Z and Y steps through the edits, wherever the focus is in `area`. */
  keys(area: HTMLElement): void;
}

/** A toolbar button that shows a picture; its name, and the keys that do the same, show on hover. */
export function toolButton(ui: WebUi, mark: WebUiIconName, name: string, onClick: () => void, keys?: string): HTMLButtonElement {
  const button = ui.button('', { onClick });
  button.classList.add('prompt-tool');
  setTool(button, mark, name, keys);
  return button;
}
export function setTool(button: HTMLButtonElement, mark: WebUiIconName, name: string, keys?: string): void {
  button.replaceChildren(icon(button.ownerDocument, mark));
  button.setAttribute('aria-label', name);
  button.title = noted(name, keys);
}

export function promptToolbar(deps: {
  ui: WebUi;
  signal: AbortSignal;
  problem: Problem;
  /** Where the page says what state its prompt is in; the page places it. */
  status: HTMLElement;
  capabilities: Readonly<Record<string, boolean | undefined>> | undefined;
  /** The page's own buttons: before undo, and before save. */
  first?: readonly HTMLElement[];
  beforeSave?: readonly HTMLElement[];
  editor(): Editor;
  changed(): boolean;
  saving(): boolean;
  revert(): void;
  /** Saves what is unsaved; whether everything ended up saved. */
  save(anchor: HTMLElement): Promise<boolean>;
  /** The conversation took the prompt: reads back what the page shows; false when that failed or something is unsaved. */
  applied(): Promise<boolean>;
  /** Says what `status` says while nothing is under way. */
  idle(): void;
}): PromptToolbar {
  const { ui, signal, problem, editor, status } = deps;
  const el = ui.h('div', 'prompt-toolbar');
  const actions = ui.h('div', 'prompt-actions');
  status.classList.add('prompt-status');
  status.setAttribute('role', 'status');
  let busy = false;

  const undo = toolButton(ui, 'undo', S.undo, () => editor().undo(), 'Ctrl / ⌘ + Z');
  undo.disabled = true;
  const revert = toolButton(ui, 'undo-all', S.undoAll, () => deps.revert());
  revert.disabled = true;
  const save = toolButton(ui, 'save', S.saveToFile, () => void deps.save(save), 'Ctrl / ⌘ + S');
  save.disabled = true;
  actions.append(...deps.first ?? [], undo, revert, ...deps.beforeSave ?? [], save);
  if (deps.capabilities?.storage) {
    const restart = ui.button(S.restartSession, { size: 'sm', variant: 'danger', onClick: () => void run(restart, true) });
    restart.title = S.restartBody;
    actions.append(restart);
  }
  if (deps.capabilities?.sessionControl) {
    const apply = ui.button(S.reloadSession, { size: 'sm', variant: 'primary', onClick: () => void run(apply, false) });
    apply.title = S.applyHint;
    actions.append(apply);
  }
  el.append(actions);

  const say = (text: string, mark?: WebUiIconName): void => labelled(status, text, mark);
  const controls = (): void => {
    for (const button of actions.querySelectorAll<HTMLButtonElement>('button')) button.disabled = busy;
    save.disabled = revert.disabled = busy || deps.saving() || !deps.changed();
    undo.disabled = busy || !editor().canUndo();
  };
  /** Saves, then has the conversation take the saved prompt; `restart` clears the conversation first. */
  async function run(button: HTMLButtonElement, restart: boolean): Promise<void> {
    busy = true;
    controls();
    try {
      if (restart && !await ui.confirm({ title: S.restartTitle, body: S.restartBody, danger: true })) return;
      if (signal.aborted || !await deps.save(save)) return;
      say(restart ? S.restartClearing : S.reloading);
      await post(restart ? '/api/storage/clear?owner=core&key=session' : '/api/session/reload-prefix', undefined, { signal });
      if (signal.aborted) return;
      const done = await deps.applied();
      if (signal.aborted) return;
      deps.idle();
      if (done) problem(button, restart ? S.restartCleared : S.prefixReloaded, 'ok');
    } catch (error) {
      if (!signal.aborted) { deps.idle(); problem(button, errText(error)); }
    } finally {
      busy = false;
      if (!signal.aborted) controls();
      button.focus({ preventScroll: true });
    }
  }

  const store = (): void => { if (!busy) void deps.save(save); };

  return {
    el, say, controls, save: store,
    keys(area) {
      area.addEventListener('keydown', (event) => {
        if (!(event.ctrlKey || event.metaKey) || event.defaultPrevented) return;
        const key = event.key.toLowerCase();
        if (key === 's') { event.preventDefault(); store(); }
        else if (!(event.target as Element).closest('.cm-editor')) {
          if (key === 'z') { event.preventDefault(); event.shiftKey ? editor().redo() : editor().undo(); }
          if (key === 'y') { event.preventDefault(); editor().redo(); }
        }
      }, { signal });
    },
  };
}

export interface VariablePopups {
  close(): void;
  toggle(chip: HTMLElement, variable: PromptVar): void;
  isOpen(chip: HTMLElement): boolean;
}

/** The popup that says what a variable is and holds now; one at a time on a page. */
export function variablePopups(ui: WebUi, doc: Document, signal: AbortSignal): VariablePopups {
  let popup: HTMLElement | null = null;
  let owner: HTMLElement | null = null;
  const close = (): void => {
    popup?.remove(); popup = null;
    owner?.setAttribute('aria-expanded', 'false'); owner = null;
  };
  dismissable(doc, signal, { box: () => popup, trigger: () => owner, close });
  signal.addEventListener('abort', close, { once: true });
  return {
    close,
    isOpen: (chip) => owner === chip,
    toggle(chip, variable) {
      if (owner === chip) { close(); return; }
      close();
      popup = variablePopup(ui, variable);
      doc.body.append(popup);
      owner = chip;
      chip.setAttribute('aria-expanded', 'true');
      placeNear(popup, chip, { side: 'right' });
    },
  };
}

export function variableTool(ui: WebUi, doc: Document, name: WebUiIconName, text: string, onClick: () => void): HTMLButtonElement {
  const button = ui.button('', { onClick });
  button.classList.add('btn-ico', 'prompt-vars-tool');
  button.title = text;
  button.setAttribute('aria-label', text);
  button.append(icon(doc, name));
  return button;
}

export interface VariableColumn {
  /** Holds the heading, the help line, the list and the warning; empty of the first three without variables. */
  el: HTMLElement;
  /** Adds a button beside the heading, which shows for it even without variables. */
  addTool(tool: HTMLElement): void;
  /** Marks the variables `text` does not use and names those it uses that have no value. */
  update(text: string): void;
  /** Sizes each variable box to its name at the current column width. */
  fit(): void;
}

/** One template's variables: a click shows what one holds, a double click, Enter or a drag puts it in the text. */
export function variableColumn(deps: {
  ui: WebUi;
  doc: Document;
  signal: AbortSignal;
  problem: Problem;
  popups: VariablePopups;
  source: PromptDoc;
  editor(): Editor;
  /** The template's current text. */
  text(): string;
}): VariableColumn {
  const { ui, doc, signal, popups, source, editor } = deps;
  const el = ui.h('div', 'prefix-vars');
  const heading = ui.h('div', 'prompt-vars-heading');
  const title = ui.h('span', 'prompt-vars-title', S.variablesTitle);
  title.title = S.variablesTitle;
  const tools = ui.h('span', 'prompt-vars-tools');
  heading.append(title, tools);
  const list = ui.h('div', 'prompt-variable-list');
  const warning = ui.h('div', 'prompt-varwarn');
  const chips = new Map<string, HTMLButtonElement>();
  const current = (name: string): PromptVar | undefined => source.vars?.find((v) => v.name === name);

  const update = (text: string): void => {
    const used = new Set(references(text).map((r) => r.name));
    for (const [name, chip] of chips) chip.classList.toggle('varchip-unused', !used.has(name));
    const unknown = [...used].filter((name) => current(name)?.value === undefined);
    warning.textContent = unknown.length ? S.warnUnknownVars(unknown.join(S.listSep)) : '';
  };
  /** Reads the values again, so a preview shows what they are now. */
  async function refresh(anchor: HTMLElement): Promise<void> {
    try {
      const data = await get<{ prompts: PromptDoc[] }>('/api/prompts', { signal });
      const fresh = data.prompts.find((doc) => doc.key === source.key);
      if (signal.aborted || !fresh) return;
      popups.close();
      source.vars = fresh.vars;
      editor().updateVariables(source.key, fresh.vars ?? []);
      update(deps.text());
    } catch (error) {
      if (!signal.aborted) deps.problem(anchor, S.loadFailed(errText(error)));
    }
  }

  if (source.vars?.length) {
    let previewing = false;
    const preview = variableTool(ui, doc, 'eye', S.previewVariables, () => {
      popups.close();
      previewing = !previewing;
      editor().setPreview(source.key, previewing);
      const text = previewing ? S.showVariableNames : S.previewVariables;
      preview.title = text;
      preview.setAttribute('aria-label', text);
      preview.setAttribute('aria-pressed', String(previewing));
      if (previewing) void refresh(preview);
    });
    preview.classList.add('prompt-preview-toggle');
    preview.setAttribute('aria-pressed', 'false');
    tools.append(preview);
    el.append(heading, ui.h('p', 'prompt-help', S.insertHint), list);
  }
  for (const variable of source.vars ?? []) {
    /** Where the caret was before the first press of a double click moved the focus. */
    let caret = 0;
    const chip = ui.button(variable.name, { onClick: () => popups.toggle(chip, current(variable.name) ?? variable) });
    chip.className += ' varchip mono';
    chip.replaceChildren(ui.h('span', 'varchip-name', variable.name));
    chip.draggable = true;
    chip.setAttribute('aria-expanded', 'false');
    chip.addEventListener('mousedown', (event) => { if (event.detail === 1) caret = editor().view.state.selection.main.head; }, { signal });
    chip.addEventListener('dblclick', () => { popups.close(); editor().insert(source.key, variable.name, caret); }, { signal });
    chip.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); popups.close(); editor().insert(source.key, variable.name); }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const all = [...chips.values()];
        const next = all[all.indexOf(chip) + (event.key === 'ArrowDown' ? 1 : -1)];
        if (next) {
          next.focus({ preventScroll: true });
          if (!popups.isOpen(next)) next.click();
        }
      }
    }, { signal });
    chip.addEventListener('dragstart', (event) => {
      popups.close();
      event.dataTransfer!.setData(VARIABLE_DRAG_TYPE, JSON.stringify({ key: source.key, name: variable.name }));
      event.dataTransfer!.effectAllowed = 'copy';
    }, { signal });
    chips.set(variable.name, chip);
    list.append(chip);
  }
  el.append(warning);

  return {
    el, update,
    addTool(tool) {
      tools.append(tool);
      if (!heading.isConnected && heading.parentElement !== el) el.prepend(heading);
    },
    fit: () => { if (chips.size) fitVariableChips(list, chips); },
  };
}
