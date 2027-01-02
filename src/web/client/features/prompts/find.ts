/**
 * Find and replace inside one section of the prompt editor. The box floats at the section's top right and
 * stays in view while the section scrolls; it searches only that section, and each section keeps its own query.
 */
import { Facet, Prec, StateEffect, StateField, type EditorState, type Range } from '@codemirror/state';
import { BlockType, Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { SearchQuery } from '@codemirror/search';
import { icon, type WebUiIconName } from '../../ui/icons.ts';
import { S } from './strings.ts';

/** A section's range at the time the box opened, mapped through later edits like the section itself. */
interface Find { from: number; to: number; query: SearchQuery }
export interface FindSection { key: string; from: number; to: number; editable: boolean }
/** Replace in the box: Ctrl+H, or Cmd+Option+F on macOS, where Cmd+H hides the app. */
export const REPLACE_KEY = { key: 'Mod-h', mac: 'Mod-Alt-f' };

const setFind = StateEffect.define<Find | null>();
const findField = StateField.define<Find | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setFind)) return e.value;
    return value && tr.docChanged ? { ...value, from: tr.changes.mapPos(value.from, -1), to: tr.changes.mapPos(value.to, 1) } : value;
  },
});
export const findExtension = [
  findField,
  // Below the chip decorations: CodeMirror wraps a widget only in lower-ranked marks, and only inclusive ones reach its end
  Prec.lowest(EditorView.decorations.compute([findField, 'doc', 'selection'], (state) => highlight(state, state.field(findField)))),
];

/**
 * Text the editor draws as one unit, such as a variable chip. A match touching one grows to cover the whole chip, so it
 * shows and selects with the chip; it is never replaced, since that would rewrite the reference.
 */
export const findUnits = Facet.define<(state: EditorState) => DecorationSet>();
function grow(state: EditorState, m: Match): Match {
  for (const set of state.facet(findUnits)) {
    set(state).between(m.from, m.to, (from, to) => {
      if (from >= m.to || to <= m.from || to <= from) return;
      m = { from: Math.min(from, m.from), to: Math.max(to, m.to), units: [...(m.units ?? []), { from, to }] };
    });
  }
  return m;
}

/** A match; `match` is the regular expression's result when the query is one, `units` the chips it covers. */
interface Match { from: number; to: number; match?: RegExpExecArray; units?: Array<{ from: number; to: number }> }

function matches(state: EditorState, find: Find | null): Match[] {
  if (!find?.query.valid) return [];
  const found: Match[] = [];
  const cursor = find.query.getCursor(state, find.from, find.to);
  for (let step = cursor.next(); !step.done; step = cursor.next()) {
    // An empty match (a regular expression like `^` or `a*`) has nothing to show, select or replace
    if (step.value.to <= step.value.from) continue;
    const m = grow(state, step.value as Match);
    const last = found[found.length - 1];
    // Several matches in one chip are one match on it
    if (last?.units && m.from < last.to) {
      last.to = Math.max(last.to, m.to);
      for (const unit of m.units ?? []) if (!last.units.some((u) => u.from === unit.from)) last.units.push(unit);
    } else found.push(m);
  }
  return found;
}

/** The replace text for one match, with `$&` and `$1`-style groups filled in for a regular expression. */
function replacement(query: SearchQuery, m: Match): string {
  if (!query.regexp || !m.match) return query.replace;
  const groups = m.match;
  return query.replace.replace(/\$([$&]|\d+)/g, (all, i: string) => {
    if (i === '&') return groups[0];
    if (i === '$') return '$';
    for (let l = i.length; l > 0; l--) {
      const n = +i.slice(0, l);
      if (n > 0 && n < groups.length) return (groups[n] ?? '') + i.slice(l);
    }
    return all;
  });
}

/**
 * Every match in the section, and the current one (the selection) in a stronger color that shows without focus. A match
 * covering chips is marked in pieces: its text as text, each chip with its own mark that takes the chip's colors.
 */
function highlight(state: EditorState, find: Find | null): DecorationSet {
  const { from, to } = state.selection.main;
  const marks: Range<Decoration>[] = [];
  for (const m of matches(state, find)) {
    const cls = m.from === from && m.to === to ? 'cm-searchMatch cm-searchMatch-selected' : 'cm-searchMatch';
    let at = m.from;
    for (const unit of [...(m.units ?? [])].sort((a, b) => a.from - b.from)) {
      if (unit.from > at) marks.push(Decoration.mark({ class: cls }).range(at, unit.from));
      marks.push(Decoration.mark({ class: cls, inclusive: true }).range(unit.from, unit.to));
      at = unit.to;
    }
    if (at < m.to) marks.push(Decoration.mark({ class: cls }).range(at, m.to));
  }
  return Decoration.set(marks);
}

export function createFind(view: EditorView, options: { sectionAt(pos: number): FindSection | null; onSave(): void }) {
  const doc = view.dom.ownerDocument;
  const queries = new Map<string, string>();
  let section: FindSection | null = null;

  const track = doc.createElement('div');
  track.className = 'prompt-find-track';
  track.hidden = true;
  const box = doc.createElement('div');
  box.className = 'prompt-find';
  box.setAttribute('role', 'search');
  const button = (name: WebUiIconName, label: string, run: () => void, cls = ''): HTMLButtonElement => {
    const el = doc.createElement('button');
    el.type = 'button';
    el.className = `prompt-find-button ${cls}`.trim();
    el.title = label;
    el.setAttribute('aria-label', label);
    el.append(icon(doc, name));
    el.addEventListener('click', run);
    return el;
  };
  const field = (placeholder: string): HTMLInputElement => {
    const el = doc.createElement('input');
    el.className = 'field';
    el.placeholder = placeholder;
    el.setAttribute('aria-label', placeholder);
    el.spellcheck = false;
    return el;
  };
  const findInput = field(S.findPlaceholder);
  /** Match case, whole word and regular expression; one setting for every section. */
  const flags = { caseSensitive: false, wholeWord: false, regexp: false };
  const toggle = (name: WebUiIconName, label: string, key: keyof typeof flags): HTMLButtonElement => {
    const el = button(name, label, () => {
      flags[key] = !flags[key];
      el.setAttribute('aria-pressed', String(flags[key]));
      search(true);
      findInput.focus();
    }, 'prompt-find-toggle');
    el.setAttribute('aria-pressed', 'false');
    return el;
  };
  const findWrap = doc.createElement('div');
  findWrap.className = 'prompt-find-input';
  findWrap.append(findInput, toggle('case-sensitive', S.findMatchCase, 'caseSensitive'), toggle('whole-word', S.findWholeWord, 'wholeWord'), toggle('regex', S.findRegexp, 'regexp'));
  const replaceInput = field(S.replacePlaceholder);
  const count = doc.createElement('span');
  count.className = 'prompt-find-count';
  count.setAttribute('aria-live', 'polite');
  const expand = button('chevron-right', S.findToggleReplace, () => setReplacing(!box.classList.contains('is-replacing')), 'prompt-find-expand');
  expand.replaceChildren(Object.assign(doc.createElement('span'), { className: 'chev' }));
  const findRow = doc.createElement('div');
  findRow.className = 'prompt-find-row';
  findRow.append(findWrap, count, button('arrow-up', S.findPrevious, () => step(-1)), button('arrow-down', S.findNext, () => step(1)), button('close', S.findClose, () => close()));
  const replaceRow = doc.createElement('div');
  replaceRow.className = 'prompt-find-row prompt-find-replace';
  replaceRow.append(replaceInput, button('replace', S.replaceOne, replaceOne), button('replace-all', S.replaceAll, replaceAll));
  const rows = doc.createElement('div');
  rows.className = 'prompt-find-rows';
  rows.append(findRow, replaceRow);
  box.append(expand, rows);
  track.append(box);
  view.dom.append(track);

  // An input method's unfinished text is not the query yet; it searches once the text is committed.
  const typed = (event: Event) => {
    if ((event as InputEvent).isComposing) return;
    if (section) queries.set(section.key, findInput.value);
    search(true);
  };
  findInput.addEventListener('input', typed);
  findInput.addEventListener('compositionend', typed);
  replaceInput.addEventListener('input', () => search(false));
  box.addEventListener('keydown', (event) => {
    // Enter and Escape while an input method is open belong to it
    if (event.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const replacing = mod && (event.altKey ? event.code === 'KeyF' : key === 'h');
    if (event.key === 'Escape') close();
    else if (mod && key === 's') options.onSave();
    else if (replacing || (mod && key === 'f')) { if (replacing) setReplacing(true); (replacing ? replaceInput : findInput).select(); }
    else if (event.key === 'F3' || (mod && key === 'g')) step(event.shiftKey ? -1 : 1);
    else if (event.key === 'Enter' && event.target === findInput) step(event.shiftKey ? -1 : 1);
    else if (event.key === 'Enter' && event.target === replaceInput) { if (mod && event.altKey) replaceAll(); else replaceOne(); }
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  function setReplacing(on: boolean): void {
    on &&= !!section?.editable;
    box.classList.toggle('is-replacing', on);
    expand.setAttribute('aria-expanded', String(on));
  }
  function current(): Find | null { return view.state.field(findField); }
  function query(): SearchQuery {
    return new SearchQuery({ search: findInput.value, replace: replaceInput.value, literal: true, ...flags });
  }
  /**
   * Applies the typed query to the section the box is in. With `seek`, a changed search (not just a changed replace text)
   * also selects the first match from the selection's start on, wrapping, so the count reads "n / total" from the first key.
   */
  function search(seek: boolean): void {
    const find = current();
    if (!find) return;
    view.dispatch({ effects: setFind.of({ ...find, query: query() }) });
    const all = seek ? matches(view.state, current()) : [];
    const start = view.state.selection.main.from;
    if (all.length) select(all.find((m) => m.from >= start) ?? all[0]);
    else showCount();
  }
  function showCount(): void {
    const find = current();
    const all = matches(view.state, find);
    const { from, to } = view.state.selection.main;
    const at = all.findIndex((m) => m.from === from && m.to === to);
    const none = !!findInput.value && !all.length;
    const invalid = !!findInput.value && !!find && !find.query.valid;
    // "n / total" in every language, n being 0 while the selection is on no match; the words go to the tooltip.
    count.textContent = findInput.value ? `${at + 1} / ${all.length}` : '';
    count.title = invalid ? S.findInvalid : none ? S.findNone : '';
    count.classList.toggle('is-none', none);
    findWrap.classList.toggle('is-none', none);
    findInput.setAttribute('aria-invalid', String(invalid));
  }
  function select(match: { from: number; to: number }): void {
    view.dispatch({ selection: { anchor: match.from, head: match.to }, scrollIntoView: true, userEvent: 'select.search' });
    showCount();
  }
  function step(dir: 1 | -1): void {
    const all = matches(view.state, current());
    if (!all.length) return;
    const { from, to } = view.state.selection.main;
    const next = dir > 0 ? all.find((m) => m.from >= to && !(m.from === from && m.to === to)) ?? all[0]
      : [...all].reverse().find((m) => m.to <= from) ?? all[all.length - 1];
    select(next);
  }
  function replaceOne(): void {
    const find = current();
    if (!find || !section?.editable) return;
    const { from, to } = view.state.selection.main;
    const hit = matches(view.state, find).find((m) => m.from === from && m.to === to);
    if (!hit || hit.units) { step(1); return; }
    const insert = replacement(find.query, hit);
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.replace' });
    step(1);
  }
  function replaceAll(): void {
    const find = current();
    if (!find || !section?.editable) return;
    const changes = matches(view.state, find).filter((m) => !m.units).map((m) => ({ from: m.from, to: m.to, insert: replacement(find.query, m) }));
    if (changes.length) view.dispatch({ changes, userEvent: 'input.replace.all' });
    showCount();
  }
  /** `focus` returns the keyboard to the text; not when the box closes because its section folded or went away. */
  function close(focus = true): void {
    track.hidden = true;
    section = null;
    view.dispatch({ effects: setFind.of(null) });
    if (focus) view.focus();
  }

  return {
    /** Opens the box on the caret's section; false when the caret is in no open section. */
    open(replacing: boolean): boolean {
      const { head, from, to } = view.state.selection.main;
      const target = options.sectionAt(head);
      if (!target) return false;
      section = target;
      const selected = view.state.sliceDoc(from, to);
      if (selected && !selected.includes('\n')) queries.set(target.key, selected);
      findInput.value = queries.get(target.key) ?? '';
      box.classList.toggle('is-readonly', !target.editable);
      setReplacing(replacing);
      view.dispatch({ effects: setFind.of({ from: target.from, to: target.to, query: query() }) });
      track.hidden = false;
      this.place();
      search(true);
      (replacing && target.editable && findInput.value ? replaceInput : findInput).select();
      return true;
    },
    step(dir: 1 | -1): boolean { if (track.hidden) return false; step(dir); return true; },
    close(focus = true): boolean { if (track.hidden) return false; close(focus); return true; },
    /** Keeps the track over the section's text, below its header line. */
    place(): void {
      const find = current();
      if (!find || track.hidden) return;
      view.requestMeasure({
        read: () => {
          const text = (pos: number) => {
            const block = view.lineBlockAt(pos);
            return Array.isArray(block.type) ? block.type.find((b) => b.type === BlockType.Text) ?? block : block;
          };
          const dom = view.dom.getBoundingClientRect();
          const offset = view.documentTop - dom.top;
          // The left edge is the text's: a narrow editor shrinks the fields (down to 120px) before the box covers the line numbers.
          const left = view.contentDOM.getBoundingClientRect().left - dom.left;
          return { top: offset + text(find.from).top, bottom: offset + text(find.to).bottom, left };
        },
        write: ({ top, bottom, left }) => {
          track.style.left = `${left}px`;
          track.style.top = `${top}px`;
          track.style.height = `${Math.max(0, bottom - top)}px`;
        },
      });
    },
    /** Refreshes the count after an edit or a caret move. */
    refresh(): void { if (!track.hidden) showCount(); },
    /** The section being searched while the box is open. */
    section(): string | null { return track.hidden ? null : section?.key ?? null; },
  };
}
