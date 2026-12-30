/**
 * A World's templates on its own page, each in the 系统提示词 editor without block headers, its
 * variables beside it. Each has the 系统提示词 page's toolbar without folding: undo, revert, save, and where
 * Core offers them clearing the conversation (`storage`) and applying the saved prompt to it
 * (`sessionControl`). Saving writes the deployment's copy; “恢复默认版本” removes that copy. A page with
 * more than one template titles each. What state a template is in stands at the start of its toolbar.
 */

import { errText, isAbort } from '../../ui/errors.ts';
import { actionProblem, readFeedback } from '../../ui/problem.ts';
import type { WebUi, Disposable } from '../../../shared/client-panel.ts';
import { get, post } from '../../core/api.ts';
import type { Lifecycle } from '../../core/lifecycle.ts';
import { createPrefixEditor } from './editor.ts';
import { S } from './strings.ts';
import { promptToolbar, savePrompt, toolButton, variableColumn, variablePopups, variableTool } from './tools.ts';
import type { PromptDoc, PromptsView } from './view.ts';

export interface TemplateViewDeps {
  ui: WebUi;
  lifecycle: Lifecycle;
  signal: AbortSignal;
  addLeaveGuard(fn: () => string | null): Disposable;
  onError(err: unknown): void;
  /** The templates of this page. */
  keys: readonly string[];
  /** Opens this page's 配置; absent when the page has none. */
  openConfig?: () => void;
  /** Core's capabilities: `storage` offers clearing the conversation, `sessionControl` applying the prompt to it. */
  capabilities?: Readonly<Record<string, boolean | undefined>>;
}

interface TemplateEditor { el: HTMLElement; idle(): void; dispose(): void }

export function createTemplateView(deps: TemplateViewDeps): PromptsView {
  const { ui, signal } = deps;
  const el = ui.h('div', 'template-library');
  const doc = el.ownerDocument;
  const problem = actionProblem(ui, doc, signal);
  const wanted = new Set(deps.keys);
  /** Titles of the templates with unsaved edits. */
  const dirty = new Set<string>();
  /** What the page shows, by template. */
  const editors = new Map<string, TemplateEditor>();
  /** Templates saved since the conversation last took the prompt, which it takes whole. */
  const pending = new Set<string>();

  deps.lifecycle.own(deps.addLeaveGuard(() => (dirty.size ? S.leaveUnsavedNamed([...dirty].join(S.listSep)) : null)));
  deps.lifecycle.own({ dispose: () => { for (const e of editors.values()) e.dispose(); editors.clear(); } });

  const popups = variablePopups(ui, doc, signal);

  function editorFor(source: PromptDoc, titled: boolean): TemplateEditor {
    // the editor joins lines with \n, whatever the file has
    source.content = source.content.replace(/\r\n?/g, '\n');
    const wrap = ui.h('div', 'template-edit');
    if (titled) wrap.append(ui.section(source.title));
    const status = ui.h('span');
    const stage = ui.h('div', 'prefix-stage template-stage');
    const side = ui.h('div', 'template-side tone-world');
    const column = variableColumn({ ui, doc, signal, problem, popups, source, editor: () => editor, text: () => text });
    const vars = column.el;
    side.append(vars);
    if (deps.openConfig) column.addTool(variableTool(ui, doc, 'settings', S.worldSettings, deps.openConfig));
    side.hidden = !source.vars?.length && !deps.openConfig;
    const host = ui.h('div', 'prefix-host');
    stage.append(side, host);

    let revision = source.revision;
    let text = source.content;
    let saving = false;
    const loadedText = (): string => source.origin === 'deployment'
      ? S.loadedFromDeployment
      : source.origin === 'package'
        ? S.loadedFromPackage
        : source.origin === 'module'
          ? S.loadedFromWorld
          : S.loadedFromSource;
    const changed = (): boolean => text !== source.content;

    /** The default is back but its text was not read yet: pressing again only reads it. */
    let restored = false;
    const reset = toolButton(ui, 'reset', S.resetToWorld, () => void restoreDefault());
    const bar = promptToolbar({
      ui, signal, problem, status, capabilities: deps.capabilities, beforeSave: [reset],
      editor: () => editor, changed, saving: () => saving,
      revert() { popups.close(); editor.restore(new Map([[source.key, source.content]])); },
      save: persist,
      async applied() { pending.clear(); for (const e of editors.values()) e.idle(); return true; },
      idle: () => sayIdle(),
    });
    const toolbar = bar.el;
    toolbar.prepend(status);
    wrap.append(toolbar, stage);
    bar.keys(wrap);

    function controls(): void {
      bar.controls();
      reset.hidden = source.origin !== 'deployment';
      if (changed()) dirty.add(source.title); else dirty.delete(source.title);
    }
    /** What the status says while nothing is under way. */
    const idleText = (): string => changed() ? S.unsaved : restored ? S.resetDone : pending.has(source.key) ? S.pendingApply : loadedText();
    const sayIdle = (): void => bar.say(idleText(), changed() ? 'pencil' : undefined);
    let frame = 0;
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; position(); });
    };
    const editor = createPrefixEditor({
      parent: host,
      headers: false,
      onChange(changes) {
        for (const change of changes) if (change.sourceKey === source.key) text = change.text;
        controls();
        sayIdle();
        column.update(text);
      },
      onSave: () => bar.save(),
      onHistory: controls,
      onGeometry: schedule,
      onFold() { /* one template, never folded */ },
    });
    /** The variable column sticks as far below the stuck toolbar as it starts below it, so the two scroll as one; the text is at least as tall as the column. */
    function position(): void {
      // read from sizes and margins: a stuck toolbar's offsetTop is where it is stuck
      const gap = parseFloat(getComputedStyle(toolbar).marginBottom) + parseFloat(getComputedStyle(stage).marginTop);
      wrap.style.setProperty('--prompt-sticky-top', `${toolbar.offsetHeight + gap}px`);
      if (side.hidden) return;
      column.fit();
      // on a narrow page the variables stand above the text
      if (getComputedStyle(stage).flexDirection === 'column') { editor.setSpacing([{ minHeight: 0, padding: 0, top: 0 }]); return; }
      const [g] = editor.blockGeometry();
      if (!g) return;
      const minHeight = Math.ceil(vars.offsetHeight + 16);
      editor.setSpacing([{ minHeight, padding: Math.max(0, Math.ceil(minHeight - (g.height - g.padding))), top: 0 }]);
    }
    editor.setBlocks([{
      title: source.title, description: '', sourceKey: source.key, tone: 'world', text, vars: source.vars, collapsed: false,
    }]);
    const observer = new ResizeObserver(schedule);
    observer.observe(stage);
    observer.observe(vars);

    /** Whether the template ends up saved. */
    async function persist(anchor: HTMLElement): Promise<boolean> {
      if (saving) return false;
      if (!changed()) return true;
      saving = true;
      controls();
      bar.say(S.saving);
      const content = text;
      try {
        const out = await savePrompt(ui, source, content, revision, signal);
        if (!out) { sayIdle(); return false; }
        source.content = content;
        revision = out.revision;
        source.origin = 'deployment';
        restored = false;
        if (deps.capabilities?.sessionControl) pending.add(source.key);
        sayIdle();
        if (!pending.has(source.key)) problem(anchor, S.afterReload, 'ok');
        return !changed();
      } catch (err) {
        if (isAbort(err)) return false;
        deps.onError(err);
        sayIdle();
        problem(anchor, S.saveFailed(errText(err)));
        return false;
      } finally {
        saving = false;
        if (!signal.aborted) controls();
      }
    }

    /** Deletes the deployment's copy and loads this template again: the World's own version comes back, and the page's other templates stay as they are. */
    async function restoreDefault(): Promise<void> {
      if ((!restored || changed()) && !await ui.confirm({ title: S.resetTitle(source.title), body: S.resetBody, danger: true })) return;
      bar.say(S.resetting);
      try {
        if (!restored) {
          const out = await post<{ error?: string; result?: string }>('/api/prompts/reset', { key: source.key }, { signal });
          if (out?.error) throw new Error(out.error);
          restored = true;
        }
        const fresh = (await get<{ prompts: PromptDoc[] }>('/api/prompts', { signal })).prompts.find((p) => p.key === source.key);
        if (!fresh) throw new Error(S.noTemplatesScoped);
        dirty.delete(source.title);
        popups.close();
        if (deps.capabilities?.sessionControl) pending.add(source.key);
        const next = editorFor(fresh, titled);
        wrap.replaceWith(next.el);
        editors.get(source.key)?.dispose();
        editors.set(source.key, next);
      } catch (err) {
        if (isAbort(err)) return;
        deps.onError(err);
        sayIdle();
        problem(reset, (restored ? S.resetUnread : S.resetFailed)(errText(err)));
      }
    }

    controls();
    sayIdle();
    column.update(text);
    return {
      el: wrap,
      idle() { if (!saving) sayIdle(); },
      dispose() { observer.disconnect(); cancelAnimationFrame(frame); editor.dispose(); },
    };
  }

  const reading = readFeedback(el.ownerDocument, { signal: signal, words: S.templatesLoadFailed, retry: () => load() });
  async function load(): Promise<void> {
    try {
      const data = await get<{ prompts?: PromptDoc[] }>('/api/prompts', { signal });
      if (signal.aborted) return;
      reading.ok();
      for (const e of editors.values()) e.dispose();
      editors.clear();
      el.replaceChildren();
      el.append(reading.el);
      dirty.clear();
      popups.close();
      const docs = (data?.prompts ?? []).filter((p) => wanted.has(p.key));
      if (!docs.length) { el.appendChild(ui.placeholder(S.noTemplatesScoped)); return; }
      for (const source of docs) {
        const editor = editorFor(source, docs.length > 1);
        editors.set(source.key, editor);
        el.appendChild(editor.el);
      }
    } catch (err) {
      if (!reading.failed(err)) return;
      if (!reading.loaded) el.replaceChildren(reading.el);
      else el.prepend(reading.el);
      deps.onError(err);
    }
  }

  return { el, load };
}
