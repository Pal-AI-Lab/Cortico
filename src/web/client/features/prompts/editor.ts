/** Templates remain ranges in one document; folds and variable values only affect presentation. */
import { EditorSelection, EditorState, Facet, StateEffect, StateField, Transaction, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, lineNumbers, dropCursor, highlightSpecialChars, tooltips, type Command, type Rect, type DecorationSet } from '@codemirror/view';
import {
  history, historyKeymap, defaultKeymap, isolateHistory, undo, redo, undoDepth, indentMore, indentLess,
  selectParentSyntax, toggleComment, toggleBlockComment, cursorMatchingBracket, indentSelection, cursorSyntaxLeft, cursorSyntaxRight,
} from '@codemirror/commands';
import { selectNextOccurrence } from '@codemirror/search';
import { acceptCompletion, autocompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { motionTiming } from '../../core/motion.ts';
import { named } from '../../core/punctuation.ts';
import { icon } from '../../ui/icons.ts';
import { createFind, findExtension, findUnits, REPLACE_KEY } from './find.ts';
import type { PromptVar } from './view.ts';
import { S } from './strings.ts';

export interface PrefixBlock {
  title: string;
  description: string;
  sourceKey?: string;
  tone: 'persona' | 'world' | 'derived';
  text: string;
  vars?: readonly PromptVar[];
  collapsed?: boolean;
}
interface BlockRange { block: PrefixBlock; from: number; to: number; collapsed: boolean; preview: boolean; minHeight: number; padding: number; top: number }
const setBlocks = StateEffect.define<BlockRange[]>();
const setCollapsed = StateEffect.define<{ index: number; collapsed: boolean }>();
const setVariables = StateEffect.define<{ key: string; values: readonly PromptVar[] }>();
/** `top` keeps room above a section's text for a label that stands over it instead of beside it. */
export interface BlockSpacing { minHeight: number; padding: number; top: number }
const setSpacing = StateEffect.define<BlockSpacing[]>();
const setPreview = StateEffect.define<{ key: string; preview: boolean }>();
const restoreSources = StateEffect.define<null>();
const setHover = StateEffect.define<number>();
const hoverField = StateField.define<number>({
  create: () => -1,
  update: (value, tr) => tr.effects.find((e) => e.is(setHover))?.value ?? value,
});
/** The section an edit was refused in; `n` counts refusals so a repeated one restarts the animation. */
const flashSection = StateEffect.define<number>();
const clearFlash = StateEffect.define<null>();
const flashField = StateField.define<{ index: number; n: number }>({
  create: () => ({ index: -1, n: 0 }),
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(flashSection)) return { index: e.value, n: value.n + 1 };
      if (e.is(clearFlash)) return { ...value, index: -1 };
    }
    return value;
  },
});
const blockField = StateField.define<BlockRange[]>({
  create: () => [],
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setBlocks)) return effect.value;
    return value.map((range, index) => {
      let next = tr.docChanged ? { ...range, from: tr.changes.mapPos(range.from, -1), to: tr.changes.mapPos(range.to, 1) } : range;
      for (const effect of tr.effects) {
        if (effect.is(setCollapsed) && effect.value.index === index) next = { ...next, collapsed: effect.value.collapsed };
        if (effect.is(setPreview) && effect.value.key === next.block.sourceKey) next = { ...next, preview: effect.value.preview };
        if (effect.is(setVariables) && effect.value.key === next.block.sourceKey) next = { ...next, block: { ...next.block, vars: effect.value.values } };
        if (effect.is(setSpacing)) next = { ...next, ...effect.value[index] };
      }
      return next;
    });
  },
});
/** Whether each block opens with its `//` description line and fold button. */
const blockHeaders = Facet.define<boolean, boolean>({ combine: (values) => values[0] ?? true });
export const VARIABLE_DRAG_TYPE = 'application/x-cortico-prompt-variable';

export function references(text: string): Array<{ name: string; from: number; to: number; token: string; fallback?: string }> {
  return [...text.matchAll(/\{\{\s*([\w.-]+)\s*(?:\|([^}]*))?\}\}/g)].map((m) => ({
    name: m[1], from: m.index!, to: m.index! + m[0].length, token: m[0], fallback: m[2]?.trim(),
  }));
}

function valueOf(variable: PromptVar, fallback?: string): string {
  return variable.value || fallback || S.emptyValue;
}

class VariableWidget extends WidgetType {
  constructor(readonly variable: PromptVar, readonly token: string, readonly preview: boolean, readonly fallback?: string) { super(); }
  eq(other: VariableWidget): boolean {
    return this.token === other.token && this.preview === other.preview && this.variable.value === other.variable.value
      && this.variable.description === other.variable.description && this.variable.multiline === other.variable.multiline;
  }
  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const root = doc.createElement('span');
    root.className = `prompt-reference${this.preview ? ' is-preview' : ''}`;
    root.dataset.variable = this.variable.name;
    root.contentEditable = 'false';
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'prompt-reference-label';
    button.draggable = true;
    button.textContent = this.preview ? this.variable.value === undefined ? this.token : valueOf(this.variable, this.fallback) : this.variable.name;
    button.title = named(this.variable.name, this.variable.description);
    const remove = doc.createElement('button');
    remove.type = 'button';
    remove.className = 'prompt-reference-remove';
    remove.append(icon(doc, 'close'));
    remove.title = S.removeReference;
    remove.setAttribute('aria-label', named(S.removeReference, this.variable.name));
    const range = () => {
      const at = view.posAtDOM(root);
      return references(view.state.doc.toString()).find((r) => r.from === at);
    };
    remove.addEventListener('click', () => {
      const r = range();
      if (r) {
        // Undo returns to the edited reference, even when focus was in another section.
        view.dispatch({ selection: { anchor: r.from }, annotations: Transaction.addToHistory.of(false) });
        view.dispatch({ changes: { from: r.from, to: r.to }, selection: { anchor: r.from }, userEvent: 'delete', annotations: isolateHistory.of('full') });
      }
      view.focus();
    });
    button.addEventListener('dragstart', (event) => {
      const r = range();
      if (!r) return;
      event.dataTransfer!.setData(VARIABLE_DRAG_TYPE, JSON.stringify({
        key: view.state.field(blockField).find((b) => r.from >= b.from && r.to <= b.to)?.block.sourceKey, name: r.name, from: r.from, to: r.to, token: r.token,
      }));
      event.dataTransfer!.effectAllowed = 'move';
    });
    root.append(button, remove);
    return root;
  }
  ignoreEvent(): boolean { return true; }
}


class SectionHeader extends WidgetType {
  constructor(readonly index: number, readonly description: string, readonly collapsed: boolean, readonly top: number, readonly height = 0) { super(); }
  eq(other: SectionHeader): boolean { return this.index === other.index && this.description === other.description && this.collapsed === other.collapsed && this.top === other.top && this.height === other.height; }
  toDOM(view: EditorView): HTMLElement {
    const el = view.dom.ownerDocument.createElement('div');
    el.className = 'prefix-comment';
    el.dataset.block = String(this.index);
    if (this.collapsed) el.style.height = `${this.height}px`;
    if (this.top) el.style.paddingTop = `${this.top}px`;
    const text = view.dom.ownerDocument.createElement('span');
    text.className = 'prefix-comment-text';
    text.textContent = this.description;
    const status = view.dom.ownerDocument.createElement('button');
    status.type = 'button';
    status.className = `prefix-fold-status ${this.collapsed ? 'is-collapsed' : 'is-expanded'}`;
    status.append(Object.assign(view.dom.ownerDocument.createElement('span'), { className: 'chev' }));
    status.setAttribute('aria-label', this.collapsed ? S.collapsed : S.expanded);
    status.setAttribute('aria-expanded', String(!this.collapsed));
    status.title = this.collapsed ? S.collapsed : S.expanded;
    status.addEventListener('click', () => {
      view.dispatch({ effects: setCollapsed.of({ index: this.index, collapsed: !this.collapsed }) });
      view.contentDOM.querySelector<HTMLButtonElement>(`.prefix-comment[data-block="${this.index}"] button`)?.focus({ preventScroll: true });
    });
    el.append(text, status);
    return el;
  }
}

function decorate(state: EditorState): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const headers = state.facet(blockHeaders);
  state.field(blockField).forEach((range, index) => {
    const { block, from, to } = range;
    if (range.collapsed && headers) {
      decorations.push(Decoration.replace({ widget: new SectionHeader(index, block.description, true, range.top, range.minHeight), block: true }).range(from, to));
      return;
    }
    if (headers) decorations.push(Decoration.widget({ widget: new SectionHeader(index, block.description, false, range.top), block: true, side: -1 }).range(from));
    for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) {
      const line = state.doc.line(n);
      decorations.push(Decoration.line({
        class: `cm-block cm-block-${block.tone}${line.from === from ? ' cm-block-first' : ''}`,
        attributes: {
          'data-prompt-section': String(index),
          ...(n === state.doc.lineAt(to).number ? { style: `padding-bottom:${range.padding}px` } : {}),
        },
      }).range(line.from));
    }
    const declared = new Map(block.vars?.map((v) => [v.name, v]));
    for (const ref of references(state.doc.sliceString(from, to))) {
      const variable = declared.get(ref.name);
      if (variable) decorations.push(Decoration.replace({ widget: new VariableWidget(variable, ref.token, range.preview, ref.fallback) }).range(from + ref.from, from + ref.to));
    }
  });
  return Decoration.set(decorations, true);
}
const decorations = StateField.define<DecorationSet>({
  create: decorate,
  update: (value, tr) => tr.docChanged || tr.effects.some((e) => e.is(setBlocks) || e.is(setCollapsed) || e.is(setVariables) || e.is(setSpacing) || e.is(setPreview)) ? decorate(tr.state) : value,
  provide: (field) => [
    EditorView.decorations.from(field), EditorView.atomicRanges.of((view) => view.state.field(field)), findUnits.of((state) => state.field(field)),
  ],
});
const interactionDecorations = EditorView.decorations.compute(
  [blockField, hoverField, flashField, 'selection', 'doc'],
  (state) => {
    const ranges: Range<Decoration>[] = [];
    const caret = state.selection.main.head;
    state.field(blockField).forEach((r, index) => {
      if (r.collapsed) return;
      const active = r.block.sourceKey && caret >= r.from && caret <= r.to;
      const hovered = state.field(hoverField) === index;
      if (!active && !hovered) return;
      for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) {
        ranges.push(Decoration.line({ class: `${active ? 'cm-block-active' : ''} ${hovered ? 'cm-block-hover' : ''}` }).range(state.doc.line(n).from));
      }
    });
    const flash = state.field(flashField);
    const flashed = state.field(blockField)[flash.index];
    if (flashed && !flashed.collapsed) {
      for (let n = state.doc.lineAt(flashed.from).number; n <= state.doc.lineAt(flashed.to).number; n++) {
        ranges.push(Decoration.line({ class: `cm-block-refused-${flash.n % 2}` }).range(state.doc.line(n).from));
      }
    }
    return Decoration.set(ranges, true);
  },
);

/** A section's identity across block refreshes: its source file, or the title of a generated section. */
function sectionKey(range: BlockRange): string {
  return range.block.sourceKey ?? `title:${range.block.title}`;
}

/** Index of the section holding `pos`. Sections never share a position: the newline between two belongs to neither. */
function sectionAt(blocks: readonly BlockRange[], pos: number): number {
  return blocks.findIndex((r) => pos >= r.from && pos <= r.to);
}

/**
 * Each section is its own file. An edit changes one expanded source section, or the whole transaction is
 * refused and the caret's section flashes. Undo and redo may span sections, since a restore changes several at once.
 */
const sourceGuard = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.effects.some((e) => e.is(setBlocks) || e.is(restoreSources))) return tr;
  const blocks = tr.startState.field(blockField);
  const fromHistory = tr.isUserEvent('undo') || tr.isUserEvent('redo');
  const touched = new Set<number>();
  tr.changes.iterChangedRanges((from, to) => {
    const index = sectionAt(blocks, from);
    const block = blocks[index];
    touched.add(block && to <= block.to && block.block.sourceKey && (fromHistory || !block.collapsed) ? index : -1);
  });
  if (!touched.has(-1) && (fromHistory || touched.size === 1)) return tr;
  return { effects: flashSection.of(sectionAt(blocks, tr.startState.selection.main.head)) };
});

/** A selection stays inside the section its anchor is in; an empty caret moves freely. */
const sectionSelection = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.effects.some((e) => e.is(setBlocks))) return tr;
  const blocks = tr.state.field(blockField);
  let clamped = false;
  const ranges = tr.selection.ranges.map((range) => {
    const block = blocks[sectionAt(blocks, range.anchor)];
    if (range.empty || !block || (range.head >= block.from && range.head <= block.to)) return range;
    clamped = true;
    return EditorSelection.range(range.anchor, Math.min(block.to, Math.max(block.from, range.head)));
  });
  return clamped ? [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex), sequential: true }] : tr;
});

const selectSection: Command = (view) => {
  const blocks = view.state.field(blockField);
  const block = blocks[sectionAt(blocks, view.state.selection.main.head)];
  if (block && !block.collapsed) view.dispatch({ selection: { anchor: block.from, head: block.to }, userEvent: 'select' });
  return true;
};

/** Tab indents at the caret, or every selected line when there is a selection. Escape then Tab leaves the editor. */
const tab: Command = (view) => {
  if (!view.state.selection.main.empty) return indentMore(view);
  view.dispatch(view.state.replaceSelection('  '), { scrollIntoView: true, userEvent: 'input' });
  return true;
};
/** Commands that need a syntax tree or comment syntax, which prompt text has neither of. */
const codeOnly = new Set<Command>([selectParentSyntax, toggleComment, toggleBlockComment, cursorMatchingBracket, indentSelection, cursorSyntaxLeft, cursorSyntaxRight]);

/** After `{{`, offers the variables the caret's section declares; picking one completes the reference. */
function variableCompletions(context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/\{\{\s*[\w.-]*$/);
  if (!typed) return null;
  const blocks = context.state.field(blockField);
  const block = blocks[sectionAt(blocks, context.pos)];
  if (!block?.block.sourceKey || block.collapsed || !block.block.vars?.length) return null;
  const from = context.pos - /[\w.-]*$/.exec(typed.text)![0].length;
  const line = context.state.doc.lineAt(context.pos);
  const closed = /^\s*\}\}/.test(line.text.slice(context.pos - line.from));
  return {
    from,
    validFor: /^[\w.-]*$/,
    options: block.block.vars.map((v) => ({ label: v.name, info: v.description, apply: closed ? v.name : `${v.name}}}` })),
  };
}

/** Popups keep this far from the window's edges and the editor's frame, like the console's other dropdowns and hints. */
const EDGE = 8;
/** The gap between the variable list and its description card. */
const INFO_GAP = 8;
/** The description card's widest and tallest; longer text scrolls inside it. */
const INFO_WIDTH = 260;
const INFO_HEIGHT = 200;
/** Below this much room beside the list, the card goes under (or over) it instead. */
const INFO_MIN_WIDTH = 120;
/**
 * The list row's text starts 2px below the row; the card's starts 7px below the card (1px border, 6px padding). The card
 * sits this much above the row so the two lines of text are level, which puts the first row's card flush with the list.
 */
const INFO_LIFT = 5;

/**
 * Puts the description card beside the highlighted row, level with it. The side comes from the list's place alone, never
 * from the text in the card, so it stays on one side while the highlight moves: the right when a full card fits there,
 * else the left when it fits there, else whichever side has more room, with the text wrapping and scrolling inside.
 * With too little room on both sides the card goes under the list (or over it). It never leaves `space`.
 */
export function positionInfo(_view: EditorView, list: Rect, option: Rect, info: Rect, space: Rect): { style: string; class: string } {
  const height = Math.min(info.bottom - info.top, INFO_HEIGHT, space.bottom - space.top);
  const maxHeight = Math.min(INFO_HEIGHT, space.bottom - space.top);
  const right = space.right - list.right - INFO_GAP;
  const left = list.left - space.left - INFO_GAP;
  if (Math.max(right, left) >= INFO_MIN_WIDTH) {
    const side = right >= INFO_WIDTH || (left < INFO_WIDTH && right >= left) ? 'right' : 'left';
    const top = Math.max(space.top, Math.min(option.top - INFO_LIFT, space.bottom - height));
    // `list` is the tooltip's border box; the card is placed from inside its 1px border
    return {
      style: `top:${top - list.top - 1}px; max-width:${Math.min(INFO_WIDTH, side === 'right' ? right : left)}px; max-height:${maxHeight}px`,
      class: `cm-completionInfo-${side}`,
    };
  }
  const maxWidth = Math.min(INFO_WIDTH, space.right - list.left);
  const below = space.bottom - list.bottom - INFO_GAP;
  const above = list.top - space.top - INFO_GAP;
  return below >= above
    ? { style: `top:${list.bottom - list.top + INFO_GAP - 1}px; max-width:${maxWidth}px; max-height:${Math.min(INFO_HEIGHT, below)}px`, class: 'cm-completionInfo-below' }
    : { style: `bottom:${list.bottom - list.top + INFO_GAP - 1}px; max-width:${maxWidth}px; max-height:${Math.min(INFO_HEIGHT, above)}px`, class: 'cm-completionInfo-above' };
}

/**
 * The room popups get: the part of the editor's frame on screen, below the page's sticky toolbar, kept EDGE inside it and
 * the window. CodeMirror shortens the list (it scrolls) and flips it above the caret to fit, and hides it once the
 * caret scrolls out.
 */
function tooltipSpace(view: EditorView): Rect {
  const win = view.dom.ownerDocument.defaultView!;
  const frame = view.dom.getBoundingClientRect();
  let top = Math.max(0, frame.top);
  let bottom = Math.min(win.innerHeight, frame.bottom);
  for (let el = view.dom.parentElement; el; el = el.parentElement) {
    if (!/auto|scroll/.test(win.getComputedStyle(el).overflowY)) continue;
    const box = el.getBoundingClientRect();
    const sticky = parseFloat(win.getComputedStyle(view.dom).getPropertyValue('--prompt-sticky-top')) || 0;
    top = Math.max(top, box.top + sticky);
    bottom = Math.min(bottom, box.bottom);
    break;
  }
  return {
    left: Math.max(0, frame.left) + EDGE,
    right: Math.min(win.innerWidth, frame.right) - EDGE,
    top: top + EDGE,
    bottom: bottom - EDGE,
  };
}

export function createPrefixEditor(options: {
  parent: HTMLElement;
  onChange(changes: Array<{ sourceKey: string; text: string }>): void;
  onSave(): void;
  onGeometry(): void;
  onFold(index: number, collapsed: boolean): void;
  onHistory?(): void;
  /** Defaults to true. */
  headers?: boolean;
}) {
  let last = new Map<string, string>();
  let find: ReturnType<typeof createFind> | undefined;
  const view = new EditorView({
    parent: options.parent,
    state: EditorState.create({ extensions: [
      blockHeaders.of(options.headers ?? true), blockField, hoverField, flashField, decorations, interactionDecorations, sourceGuard, sectionSelection,
      history(), lineNumbers(), dropCursor(), highlightSpecialChars(), EditorView.lineWrapping, findExtension,
      autocompletion({ override: [variableCompletions], icons: false, positionInfo }),
      tooltips({ tooltipSpace }), EditorState.phrases.of(S.editorPhrases),
      EditorView.contentAttributes.of({ 'aria-label': S.title, spellcheck: 'false' }),
      keymap.of([
        { key: 'Mod-s', preventDefault: true, run: () => { options.onSave(); return true; } },
        { key: 'Mod-a', run: selectSection },
        { key: 'Mod-f', preventDefault: true, run: () => find!.open(false) },
        { ...REPLACE_KEY, preventDefault: true, run: () => find!.open(true) },
        { key: 'F3', preventDefault: true, run: () => find!.step(1), shift: () => find!.step(-1) },
        { key: 'Mod-g', preventDefault: true, run: () => find!.step(1), shift: () => find!.step(-1) },
        { key: 'Escape', run: () => find!.close() },
        { key: 'Mod-d', preventDefault: true, run: selectNextOccurrence },
        { key: 'Mod-Shift-z', preventDefault: true, run: redo },
        // Tab takes the highlighted variable like Enter while the list is open, and indents otherwise.
        { key: 'Tab', run: (v) => acceptCompletion(v) || tab(v), shift: indentLess },
        ...historyKeymap,
        ...defaultKeymap.filter((binding) => !codeOnly.has(binding.run!)),
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          const changes: Array<{ sourceKey: string; text: string }> = [];
          for (const range of update.state.field(blockField)) {
            const key = range.block.sourceKey;
            if (!key) continue;
            const text = update.state.doc.sliceString(range.from, range.to);
            if (last.get(key) !== text) { last.set(key, text); changes.push({ sourceKey: key, text }); }
          }
          if (changes.length) options.onChange(changes);
        }
        for (const transaction of update.transactions) for (const effect of transaction.effects) {
          if (effect.is(setCollapsed)) options.onFold(effect.value.index, effect.value.collapsed);
          if (effect.is(flashSection)) {
            const n = update.state.field(flashField).n;
            // the `section-refused` animation in prompts.css lasts --motion-slow
            setTimeout(() => { if (view.state.field(flashField).n === n) view.dispatch({ effects: clearFlash.of(null) }); }, motionTiming(view.dom, 'slow').duration);
          }
        }
        const searched = find?.section();
        if (searched) {
          // The box closes when its section folds or leaves the page; the editor cannot dispatch while it updates.
          const block = update.state.field(blockField).find((b) => sectionKey(b) === searched);
          if (!block || block.collapsed) queueMicrotask(() => find!.close(false));
          else { find!.refresh(); if (update.docChanged || update.geometryChanged) find!.place(); }
        }
        if (update.docChanged) options.onHistory?.();
        if (update.docChanged || update.geometryChanged || update.viewportChanged || update.transactions.some((t) => t.effects.length)) options.onGeometry();
      }),
      EditorView.domEventHandlers({
        mousemove(event) {
          const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
          const index = at == null ? -1 : view.state.field(blockField).findIndex((r) => !r.collapsed && at >= r.from && at <= r.to);
          if (index !== view.state.field(hoverField)) view.dispatch({ effects: setHover.of(index) });
          return false;
        },
        mouseleave() {
          if (view.state.field(hoverField) !== -1) view.dispatch({ effects: setHover.of(-1) });
          return false;
        },
        dragover(event) {
          if (!event.dataTransfer?.types.includes(VARIABLE_DRAG_TYPE)) return false;
          event.preventDefault();
          return false;
        },
        drop(event) {
          const raw = event.dataTransfer?.getData(VARIABLE_DRAG_TYPE);
          if (!raw) return false;
          event.preventDefault();
          const data: { key: string; name: string; from?: number; to?: number; token?: string } = JSON.parse(raw);
          const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
          const range = view.state.field(blockField).find((r) => r.block.sourceKey === data.key && !r.collapsed && at != null && at >= r.from && at <= r.to);
          if (!range || !range.block.vars?.some((v) => v.name === data.name)) return true;
          const pos = outsideReference(at!);
          const moving = references(view.state.doc.toString()).find((r) => r.from === data.from && r.to === data.to && r.token === data.token && r.from >= range.from && r.to <= range.to);
          if (moving) {
            if (pos >= moving.from && pos <= moving.to) return true;
            const anchor = pos > moving.to ? pos : pos + moving.token.length;
            view.dispatch({ selection: { anchor: moving.from }, annotations: Transaction.addToHistory.of(false) });
            view.dispatch({ changes: [{ from: moving.from, to: moving.to }, { from: pos, insert: moving.token }], selection: { anchor }, userEvent: 'move.drop', annotations: isolateHistory.of('full') });
            view.focus();
          } else insert(data.key, data.name, pos);
          return true;
        },
      }),
    ] }),
  });
  find = createFind(view, {
    sectionAt(pos) {
      const block = view.state.field(blockField)[sectionAt(view.state.field(blockField), pos)];
      if (!block || block.collapsed) return null;
      return { key: sectionKey(block), from: block.from, to: block.to, editable: !!block.block.sourceKey };
    },
    onSave: options.onSave,
  });
  function outsideReference(position: number): number {
    const ref = references(view.state.doc.toString()).find((r) => r.from < position && r.to > position);
    return ref?.to ?? position;
  }
  function insert(key: string, name: string, position = view.state.selection.main.head): void {
    const range = view.state.field(blockField).find((r) => r.block.sourceKey === key);
    if (!range || range.collapsed || !range.block.vars?.some((v) => v.name === name)) return;
    const at = outsideReference(position >= range.from && position <= range.to ? position : range.to);
    const token = `{{${name}}}`;
    view.dispatch({ selection: { anchor: at }, annotations: Transaction.addToHistory.of(false) });
    view.dispatch({ changes: { from: at, insert: token }, selection: { anchor: at + token.length }, scrollIntoView: true, userEvent: 'input', annotations: isolateHistory.of('full') });
    view.focus();
    requestAnimationFrame(() => {
      for (const node of view.dom.querySelectorAll<HTMLElement>('.prompt-reference')) if (view.posAtDOM(node) === at) {
        node.classList.remove('reference-arrive');
        void node.offsetWidth;
        node.classList.add('reference-arrive');
      }
    });
  }
  return {
    view, insert,
    undo() { undo(view); view.focus(); },
    redo() { redo(view); view.focus(); },
    canUndo: () => undoDepth(view.state) > 0,
    restore(sources: ReadonlyMap<string, string>) {
      const changes = view.state.field(blockField).flatMap((r) => {
        const text = r.block.sourceKey && sources.get(r.block.sourceKey);
        return typeof text === 'string' && text !== view.state.doc.sliceString(r.from, r.to) ? [{ from: r.from, to: r.to, insert: text }] : [];
      });
      if (changes.length) view.dispatch({ changes, effects: restoreSources.of(null), userEvent: 'input.restore', annotations: isolateHistory.of('full') });
    },
    setPreview(key: string, preview: boolean) { view.dispatch({ effects: setPreview.of({ key, preview }) }); },
    /**
     * Replaces the block list outside undo history. A block whose identity and text are unchanged keeps
     * its place in the document, so undo still reaches the edits made in it; fold and preview states
     * carry over by identity.
     */
    setBlocks(blocks: PrefixBlock[]) {
      const old = view.state.field(blockField);
      const id = (block: PrefixBlock) => block.sourceKey ? `source:${block.sourceKey}` : `title:${block.title}`;
      const before = new Map(old.map((range, index) => [id(range.block), index]));
      let doc = '';
      const ranges = blocks.map((block) => {
        block = { ...block, text: view.state.toText(block.text).toString() };
        const prev = old[before.get(id(block)) ?? -1];
        const from = doc.length;
        doc += `${block.text}\n`;
        return {
          block, from, to: from + block.text.length, collapsed: block.collapsed ?? prev?.collapsed ?? block.sourceKey !== 'constitution',
          preview: prev?.preview ?? false, minHeight: prev?.minHeight ?? 50, padding: prev?.padding ?? 0, top: prev?.top ?? 0,
        };
      });
      doc = doc.slice(0, -1);
      const changes: Array<{ from: number; to: number; insert: string }> = [];
      let oldPos = 0, newPos = 0, lastKept = -1;
      for (const range of ranges) {
        const index = before.get(id(range.block)) ?? -1;
        if (index <= lastKept || view.state.doc.sliceString(old[index].from, old[index].to) !== range.block.text) continue;
        changes.push({ from: oldPos, to: old[index].from, insert: doc.slice(newPos, range.from) });
        lastKept = index;
        oldPos = old[index].to;
        newPos = range.to;
      }
      changes.push({ from: oldPos, to: view.state.doc.length, insert: doc.slice(newPos) });
      last = new Map(ranges.filter((r) => r.block.sourceKey).map((r) => [r.block.sourceKey!, r.block.text]));
      view.dispatch({
        changes: changes.filter((c) => view.state.doc.sliceString(c.from, c.to) !== c.insert),
        effects: setBlocks.of(ranges), annotations: Transaction.addToHistory.of(false),
      });
    },
    setCollapsed(index: number, collapsed: boolean) { view.dispatch({ effects: setCollapsed.of({ index, collapsed }) }); },
    text(key: string): string {
      const range = view.state.field(blockField).find((r) => r.block.sourceKey === key)!;
      return view.state.doc.sliceString(range.from, range.to);
    },
    updateVariables(key: string, values: readonly PromptVar[]) { view.dispatch({ effects: setVariables.of({ key, values }) }); },
    setSpacing(spacing: BlockSpacing[]) {
      if (view.state.field(blockField).some((r, i) => Math.abs(r.minHeight - spacing[i].minHeight) > 1 || Math.abs(r.padding - spacing[i].padding) > 1 || r.top !== spacing[i].top)) {
        view.dispatch({ effects: setSpacing.of(spacing) });
      }
    },
    blockGeometry() {
      const base = view.contentDOM.getBoundingClientRect().top;
      const blocks = view.state.field(blockField);
      const tops = blocks.map((r, index) => {
        const el = view.contentDOM.querySelector(`[data-block="${index}"]`);
        return el ? el.getBoundingClientRect().top - base : view.lineBlockAt(r.from).top;
      });
      return blocks.map((r, index) => ({ top: tops[index], height: (tops[index + 1] ?? view.contentDOM.getBoundingClientRect().height) - tops[index], collapsed: r.collapsed, padding: r.padding }));
    },
    contentTop: () => view.contentDOM.getBoundingClientRect().top,
    dispose: () => view.destroy(),
  };
}
