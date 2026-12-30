/**
 * Each section edits its source template; previews and generated sections come from Core.
 * The full prompt is the sections' text joined in order, as Core joins them for the model, rendered
 * from the current files.
 */

import { joined } from '../../core/punctuation.ts';
import { errText } from '../../ui/errors.ts';
import { actionProblem, readFeedback } from '../../ui/problem.ts';
import { fetchManifest, get } from '../../core/api.ts';
import { pageIntro } from '../../ui/page.ts';
import { labelled } from '../../ui/sheet.ts';
import { estTok } from '../live/context.ts';
import type { FeatureContext, FrameworkFeature } from '../feature.ts';
import { createPrefixEditor, type PrefixBlock } from './editor.ts';
import { S } from './strings.ts';
import { sharedTemplate } from './titles.ts';
import { promptToolbar, savePrompt, setTool, toolButton, variableColumn, variablePopups, variableTool, type VariableColumn } from './tools.ts';
import type { PromptDoc } from './view.ts';
import { motionLevel, motionTiming } from '../../core/motion.ts';

interface PrefixSegment { title: string; text: string; sourceKey?: string }
interface Section {
  segment: PrefixSegment;
  /** The template this section edits; absent for generated text and for a source Core names but does not list. */
  doc?: PromptDoc;
  tone: PrefixBlock['tone'];
  label: HTMLElement;
  toggle: HTMLButtonElement;
  badge: HTMLElement;
  /** Spans the section's height in the label column so the variable list stays in view while it scrolls. */
  cell: HTMLElement;
  vars: HTMLElement;
  /** The template's variables; absent for a section without a template. */
  column?: VariableColumn;
  divider: HTMLElement;
  collapsed: boolean;
}
let labelWidth = 190;
const FOLDS_KEY = 'cortico.prompt-folds';
let folds = new Map<string, boolean>();

/** Names the sections of Cortico's persona; any other section shows its template's own title and description. */
function description(segment: PrefixSegment, doc?: PromptDoc): { title: string; detail: string } {
  const shared = sharedTemplate(segment.sourceKey ?? segment.title);
  if (shared) return shared;
  switch (segment.sourceKey ?? segment.title) {
    case 'WORKSPACE': return { title: S.workspaceTitle, detail: S.workspaceDesc };
    case 'MEMORY': case 'memoryNote': return { title: S.memoryTitle, detail: doc?.description || S.memoryDesc };
    case 'Using your tools': case 'persona.toolUsage': return { title: S.toolUsageTitle, detail: S.generatedDesc };
    case 'PARTNER': return { title: S.partnerTitle, detail: doc?.description || S.partnerDesc };
    default: return { title: doc?.title || segment.title, detail: doc?.description ?? (segment.sourceKey ? '' : S.generatedDesc) };
  }
}

export async function mountPrompts(ctx: FeatureContext): Promise<void> {
  const { ui, root, signal } = ctx;
  try { folds = new Map(JSON.parse(sessionStorage.getItem(FOLDS_KEY) ?? '[]')); } catch { /* Keep this window's in-memory state if storage is unavailable. */ }
  const docs = new Map<string, PromptDoc>();
  const dirty = new Map<string, string>();
  const sections: Section[] = [];
  let segments: PrefixSegment[] = [];
  let loaded = false;
  let pendingApply = false;
  let savePromise: Promise<boolean> | null = null;
  const problem = actionProblem(ui, root.ownerDocument, signal);
  const popups = variablePopups(ui, root.ownerDocument, signal);
  const reading = readFeedback(root.ownerDocument, { signal, words: S.loadFailed, retry: () => refreshPreview() });
  const stage = ui.h('div', 'prefix-stage');
  const flags = ui.h('div', 'prefix-flags');
  const host = ui.h('div', 'prefix-host');
  const grip = ui.h('div', 'prefix-grip');
  const dividers = ui.h('div', 'prefix-dividers');
  stage.append(flags, grip, host, dividers);
  const full = ui.h('pre', 'mono prefix-full');
  // Folded like the palette on 开始: a rule above, the prompt in a white box once opened.
  const preview = ui.foldSheet('full-prompt', { title: S.fullPreview });
  preview.el.classList.add('fold-plain', 'prefix-preview');
  preview.body.append(full);
  function state(): void {
    bar.controls();
    bar.say(dirty.size ? S.dirtyCount(dirty.size) : pendingApply ? S.pendingApply : S.prefixStats(segments.length, ui.fmt.count(estTok(segments.map((s) => s.text).join('')))), dirty.size ? 'pencil' : undefined);
    for (const { doc, badge } of sections) {
      const changed = !!doc && dirty.has(doc.key);
      const words = changed ? S.unsaved : doc ? S.editable : S.readOnly;
      labelled(badge, doc && !segments.some((s) => s.sourceKey === doc.key) ? joined(words, S.outsidePrefix) : words, changed ? 'pencil' : null);
      badge.classList.toggle('is-dirty', changed);
    }
  }
  function open(section: Section, expanded: boolean): void {
    if (section.collapsed === !expanded) return;
    const index = sections.indexOf(section);
    editor.setCollapsed(index, !expanded);
  }
  function animateSection(section: Section, index: number): void {
    if (section.collapsed || motionLevel(window) === 'low') return;
    const targets = host.querySelectorAll(`[data-prompt-section="${index}"]`);
    for (const target of [...targets, section.vars]) {
      target.getAnimations().forEach((animation) => animation.cancel());
      target.animate([{ opacity: 0.35 }, { opacity: 1 }], motionTiming(target, 'fast'));
    }
  }
  const expand = toolButton(ui, 'expand-all', S.expandAll, () => {
    const expanded = sections.some((s) => s.collapsed);
    for (const section of sections) open(section, expanded);
  });
  const nameExpand = (): void => {
    const all = sections.every((s) => !s.collapsed);
    setTool(expand, all ? 'collapse-all' : 'expand-all', all ? S.collapseAll : S.expandAll);
  };
  const intro = pageIntro(ui, S.title, S.introDesc);
  const status = ui.h('span');
  const bar = promptToolbar({
    ui, signal, problem, status, capabilities: ctx.capabilities, first: [expand],
    editor: () => editor,
    changed: () => dirty.size > 0,
    saving: () => !!savePromise,
    revert() {
      popups.close();
      editor.restore(new Map([...dirty.keys()].map((key) => [key, docs.get(key)!.content])));
    },
    save: saveAll,
    async applied() {
      pendingApply = false;
      return await refreshPreview() && !dirty.size;
    },
    idle: state,
  });
  const toolbar = bar.el;
  toolbar.prepend(status);
  for (const el of [stage, preview.el, toolbar]) el.classList.add('hidden');
  root.append(intro, toolbar, reading.el, stage, preview.el);
  bar.keys(root);

  /**
   * Reloads the templates and the rendered prefix. A template without unsaved edits takes the listed
   * content, revision and origin; one with unsaved edits keeps its text, its undo history and the
   * revision it was loaded at.
   */
  async function refreshPreview(): Promise<boolean> {
    try {
      const [data, sources] = await Promise.all([
        get<{ segments: PrefixSegment[] }>('/api/prompts/prefix', { signal }),
        get<{ prompts: PromptDoc[] }>('/api/prompts', { signal }),
      ]);
      if (signal.aborted) return false;
      const listed = new Set(sources.prompts.map((doc) => doc.key));
      for (const key of docs.keys()) if (!listed.has(key) && !dirty.has(key)) docs.delete(key);
      for (const fresh of sources.prompts) {
        fresh.content = editor.view.state.toText(fresh.content).toString();
        const doc = docs.get(fresh.key);
        if (!doc) docs.set(fresh.key, fresh);
        else Object.assign(doc, fresh, dirty.has(doc.key) ? { content: doc.content, revision: doc.revision } : {});
      }
      loaded = true;
      for (const el of [stage, preview.el, toolbar]) el.classList.remove('hidden');
      reading.ok();
      segments = data.segments;
      layout();
      state();
      return true;
    } catch (error) {
      if (reading.failed(error) && loaded) state();
      return false;
    }
  }
  async function persist(anchor: HTMLElement): Promise<boolean> {
    for (const [key, content] of [...dirty]) {
      const doc = docs.get(key)!;
      try {
        const out = await savePrompt(ui, doc, content, doc.revision, signal);
        if (signal.aborted) return false;
        // left unsaved by choice; the others still save
        if (!out) continue;
        doc.content = content;
        doc.revision = out.revision;
        const current = editor.text(key);
        if (current === content) dirty.delete(key); else dirty.set(key, current);
        pendingApply = true;
      } catch (error) {
        if (!signal.aborted) {
          state();
          problem(anchor, S.saveFailedFor(doc.title, errText(error)));
        }
        return false;
      }
    }
    return await refreshPreview() && dirty.size === 0;
  }
  function saveAll(anchor: HTMLElement): Promise<boolean> {
    if (savePromise) return savePromise;
    if (!dirty.size) return Promise.resolve(true);
    bar.say(S.saving);
    savePromise = persist(anchor).finally(() => {
      savePromise = null;
      if (signal.aborted) return;
      bar.controls();
    });
    bar.controls();
    return savePromise;
  }
  ctx.lifecycle.own(ctx.router.addLeaveGuard(() => {
    if (!dirty.size) return null;
    // the sections by the names their labels show
    const names = [...dirty.keys()].map((key) => { const section = sections.find((s) => s.doc?.key === key); return section ? description(section.segment, section.doc).title : docs.get(key)?.title ?? key; });
    return S.leaveUnsavedNamed(names.join(S.listSep));
  }));
  let geometryFrame = 0;
  const editor = createPrefixEditor({
    parent: host,
    onChange(changes) {
      for (const { sourceKey, text } of changes) {
        const doc = docs.get(sourceKey)!;
        if (text === doc.content) dirty.delete(sourceKey); else dirty.set(sourceKey, text);
      }
      state();
      for (const section of sections) updateVariables(section);
    },
    onSave: () => bar.save(),
    onHistory: () => bar.controls(),
    onGeometry: scheduleGeometry,
    onFold(index, collapsed) {
      const section = sections[index];
      section.collapsed = collapsed;
      folds.set(section.segment.sourceKey ?? section.segment.title, collapsed);
      try { sessionStorage.setItem(FOLDS_KEY, JSON.stringify([...folds])); } catch { /* Kept in memory. */ }
      section.toggle.setAttribute('aria-expanded', String(!collapsed));
      section.cell.hidden = collapsed;
      popups.close();
      nameExpand();
      // placed before this frame is drawn: a frame later the page would move twice
      queueMicrotask(() => { if (!signal.aborted) { positionLabels(); animateSection(section, index); } });
      scheduleGeometry();
    },
  });
  ctx.lifecycle.own(editor);
  function scheduleGeometry(): void {
    if (!geometryFrame) geometryFrame = requestAnimationFrame(() => { geometryFrame = 0; positionLabels(); });
  }
  function positionLabels(): void {
    root.style.setProperty('--prompt-sticky-top', `${toolbar.offsetHeight + 12}px`);
    const geometry = editor.blockGeometry();
    const offset = editor.contentTop() - stage.getBoundingClientRect().top;
    // on a narrow page a section's flag and variables stand above its text, in room its header line keeps for them
    const stacked = getComputedStyle(grip).display === 'none';
    const spacing = geometry.map((g, index) => {
      const section = sections[index];
      if (!g.collapsed) section.column?.fit();
      const top = g.top + offset;
      if (stacked) {
        const flag = section.toggle.offsetHeight;
        section.label.style.top = `${top}px`;
        section.cell.style.top = `${flag}px`;
        section.cell.style.height = '';
        // the column has 4px of its own padding without variables
        const room = flag + (g.collapsed || section.vars.offsetHeight <= 4 ? 0 : section.cell.offsetHeight) + 6;
        return { minHeight: room + 24, padding: 0, top: room };
      }
      // Flags are centred on section edges; the variables keep clear of this flag and the next one.
      const clearance = section.toggle.offsetHeight / 2 + 8;
      section.label.style.top = section.divider.style.top = `${top}px`;
      section.cell.style.top = `${clearance}px`;
      section.cell.style.height = `${Math.max(0, g.height - 2 * clearance)}px`;
      section.divider.style.left = `${flags.offsetWidth}px`;
      const minHeight = Math.ceil(Math.max(50, g.collapsed ? 0 : 2 * clearance + section.vars.offsetHeight));
      return { minHeight, padding: g.collapsed ? 0 : Math.max(0, Math.ceil(minHeight - (g.height - g.padding))), top: 0 };
    });
    flags.style.setProperty('--flags-height', `${host.offsetHeight}px`);
    editor.setSpacing(spacing);
  }
  function applyWidth(): void {
    flags.style.setProperty('--flags-width', `${labelWidth}px`);
    scheduleGeometry();
  }
  grip.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    grip.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const start = labelWidth;
    const move = (e: PointerEvent) => {
      labelWidth = Math.max(120, Math.min(320, start + e.clientX - startX));
      applyWidth();
    };
    const end = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('lostpointercapture', end);
    };
    grip.addEventListener('pointermove', move, { signal });
    grip.addEventListener('lostpointercapture', end, { signal });
  }, { signal });
  applyWidth();
  const observer = new ResizeObserver(scheduleGeometry);
  observer.observe(stage);
  observer.observe(toolbar);
  observer.observe(flags);
  ctx.lifecycle.own({ dispose() { observer.disconnect(); cancelAnimationFrame(geometryFrame); } });

  function createSection(segment: PrefixSegment): Section {
    const doc = segment.sourceKey ? docs.get(segment.sourceKey) : undefined;
    const info = description(segment, doc);
    const collapsed = folds.get(segment.sourceKey ?? segment.title) ?? segment.sourceKey !== 'constitution';
    const tone = segment.sourceKey?.startsWith('worlds.') ? 'world' : doc ? 'persona' : 'derived';
    const label = ui.h('div', `prefix-label tone-${tone}`);
    label.dataset.source = segment.sourceKey || segment.title;
    const toggle = ui.button('', { onClick: () => { const section = sections.find((s) => s.toggle === toggle)!; open(section, section.collapsed); } });
    toggle.className = 'prefix-flag';
    toggle.setAttribute('aria-expanded', String(!collapsed));
    const key = segment.sourceKey?.startsWith('worlds.') ? segment.sourceKey : segment.title;
    const meta = ui.h('span', 'prefix-flag-meta');
    const badge = ui.h('span', 'prompt-section-badge');
    meta.append(ui.h('span', 'prefix-flag-key mono', key), badge);
    toggle.append(ui.h('span', 'prefix-flag-title', info.title), meta);
    const cell = ui.h('div', 'prefix-varcell');
    const column = doc && variableColumn({
      ui, doc: root.ownerDocument, signal, problem, popups, source: doc, editor: () => editor, text: () => editor.text(doc.key),
    });
    const vars = column?.el ?? ui.h('div', 'prefix-vars');
    cell.append(vars);
    cell.hidden = collapsed;
    label.append(toggle, cell);
    const divider = ui.h('div', `prefix-divider tone-${tone}`);
    observer.observe(vars);
    return { segment, doc, tone, label, toggle, badge, cell, vars, column, divider, collapsed };
  }

  function updateVariables({ doc, column }: Section): void {
    if (doc) column?.update(editor.text(doc.key));
  }

  /**
   * Matches the sections to the current prefix plus the templates it omits. A section whose source and
   * template presence are unchanged is reused with its fold, preview and variable list.
   */
  function layout(): void {
    popups.close();
    const omitted = [...docs.values()].filter((doc) => doc.role && !segments.some((s) => s.sourceKey === doc.key));
    const wanted = [...segments, ...omitted.map((doc) => ({ title: doc.title, sourceKey: doc.key, text: '' }))];
    const id = (segment: PrefixSegment) => segment.sourceKey ? `${docs.has(segment.sourceKey)}:${segment.sourceKey}` : segment.title;
    const previous = [...sections];
    const created: Section[] = [];
    sections.splice(0, sections.length, ...wanted.map((segment) => {
      const at = previous.findIndex((section) => id(section.segment) === id(segment));
      if (at < 0) {
        const section = createSection(segment);
        created.push(section);
        return section;
      }
      const [section] = previous.splice(at, 1);
      section.segment = segment;
      return section;
    }));
    for (const gone of previous) {
      gone.label.remove(); gone.divider.remove();
      observer.unobserve(gone.vars);
    }
    for (const section of sections) {
      flags.append(section.label);
      dividers.append(section.divider);
    }
    editor.setBlocks(sections.map(({ segment, doc, tone, collapsed }): PrefixBlock => ({
      title: segment.title, description: description(segment, doc).detail, sourceKey: doc?.key, tone,
      text: doc ? dirty.get(doc.key) ?? doc.content : segment.text, vars: doc?.vars, collapsed,
    })));
    full.textContent = segments.length ? segments.map((s) => s.text).join('') : S.prefixEmpty;
    nameExpand();
    for (const section of sections) updateVariables(section);
    if (created.length) void addSettings(created);
  }

  function openWorldConfig(pageId: string): void {
    ctx.router.navigate(['provider', pageId, '~config']);
  }

  async function addSettings(targets: Section[]): Promise<void> {
    try {
      const manifest = await fetchManifest();
      if (signal.aborted) return;
      for (const section of targets) {
        const page = manifest.providers.find((p) => p.kind === 'world' && p.prompts?.some((p) => p.key === section.segment.sourceKey));
        if (!page) continue;
        section.toggle.querySelector('.prefix-flag-title')!.textContent = page.label;
        if (manifest.framework?.capabilities?.config === false || !page.configGroups?.length) continue;
        const settings = variableTool(ui, root.ownerDocument, 'settings', S.worldSettings, () => openWorldConfig(page.id));
        settings.classList.add('prompt-settings-link');
        section.column?.addTool(settings);
        scheduleGeometry();
      }
      state();
    } catch (error) { if (!signal.aborted) ctx.onError(error); }
  }
  if (await refreshPreview() && !segments.length) bar.say(S.prefixEmpty);
}

export const promptsFeature: FrameworkFeature = {
  route: 'prompts', label: S.title, icon: 'text', navMode: 'primary', needsAny: ['prompts'], mount: mountPrompts,
};
