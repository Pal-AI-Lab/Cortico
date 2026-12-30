// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { undo, redo } from '@codemirror/commands';
import { startCompletion, currentCompletions } from '@codemirror/autocomplete';
import { templateVarNames } from '../../src/core/template.ts';
import { createPrefixEditor, positionInfo, references } from '../../src/web/client/features/prompts/editor.ts';
import { S } from '../../src/web/client/features/prompts/strings.ts';

type Any = any;
/** 查询结果按 Any 用:测试里节点必在,缺了就让断言或调用直接失败。 */
const $ = (sel: string, from: ParentNode = document): Any => from.querySelector(sel);
const $$ = (sel: string, from: ParentNode = document): Any[] => [...from.querySelectorAll(sel)];

const mounted: Any[] = [];
function mount(blocks: Any) {
  const changes = new Map();
  const parent = document.createElement('div');
  document.body.append(parent);
  const editor = createPrefixEditor({
    parent, onChange: (batch: Any) => { for (const c of batch) changes.set(c.sourceKey, c.text); },
    onSave() {}, onGeometry() {}, onFold() {},
  });
  mounted.push(editor);
  editor.setBlocks(blocks.map((block: Any) => ({ ...block, description: 'Section explanation' })));
  return { editor, changes };
}
afterEach(() => { for (const editor of mounted.splice(0)) editor.dispose(); document.body.replaceChildren(); });

describe('references', () => {
  it('recognizes the same placeholder names as the renderer, hyphens included', () => {
    const tpl = '{{world-operator.catalog}}{{x | fallback}}';
    expect(references(tpl).map((r) => r.name)).toEqual(templateVarNames(tpl));
  });
});

describe('continuous prompt document', () => {
  it('folds presentation without changing template text, including CRLF and empty sources', () => {
    const { editor, changes } = mount([
      { title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Identity\r\nVoice\r\n' },
      { title: 'ENVIRONMENT', sourceKey: 'worlds.fixture.envPrompt', tone: 'world', text: '' },
    ]);
    expect(editor.blockGeometry().map((g: Any) => g.collapsed)).toEqual([false, true]);
    const before = editor.view.state.doc.toString();
    $('.prefix-comment[data-block="0"] button', editor.view.dom).click();
    $('.prefix-comment[data-block="1"] button', editor.view.dom).click();
    expect(editor.blockGeometry().map((g: Any) => g.collapsed)).toEqual([true, false]);
    expect(editor.canUndo()).toBe(false);
    expect(editor.view.state.doc.toString()).toBe(before);
    expect(editor.text('constitution')).toBe('Identity\nVoice\n');
    expect(changes.size).toBe(0);
    editor.view.dispatch({ changes: { from: before.length, insert: 'Environment' } });
    expect(editor.text('worlds.fixture.envPrompt')).toBe('Environment');
    expect(editor.text('constitution')).toBe('Identity\nVoice\n');
  });

  it('keeps edits inside their source and rejects deletion through generated text or separators', () => {
    const { editor } = mount([
      { title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Persona' },
      { title: 'WORKSPACE', tone: 'derived', text: 'files.md' },
    ]);
    editor.setCollapsed(1, false);
    editor.view.dispatch({ changes: { from: 7, insert: '!' } });
    expect(editor.text('constitution')).toBe('Persona!');
    const before = editor.view.state.doc.toString();
    editor.view.dispatch({ changes: { from: 8, to: 10 } });
    editor.view.dispatch({ changes: { from: 11, insert: 'no' } });
    expect(editor.view.state.doc.toString()).toBe(before);
    editor.setBlocks([
      { title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Persona!', description: '' },
      { title: 'WORKSPACE', tone: 'derived', text: 'new.md', description: '' },
    ]);
    expect(editor.text('constitution')).toBe('Persona!');
    expect(editor.view.state.doc.toString()).toBe('Persona!\nnew.md');
  });

  it('keeps generated refreshes out of source undo and redo history', () => {
    const { editor } = mount([
      { title: 'WORKSPACE', tone: 'derived', text: 'files.md' },
      { title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Identity' },
    ]);
    editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: '!' }, userEvent: 'input.type' });
    editor.setBlocks([
      { title: 'WORKSPACE', tone: 'derived', text: 'files.md\nnotes.md', description: '' },
      { title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Identity!', description: '' },
    ]);
    editor.undo();
    expect(editor.view.state.doc.toString()).toBe('files.md\nnotes.md\nIdentity');
    expect(editor.canUndo()).toBe(false);
    editor.redo();
    expect(editor.view.state.doc.toString()).toBe('files.md\nnotes.md\nIdentity!');
  });

  it('inserts a reference token, removes it as a whole and undoes while its section is folded', () => {
    const key = 'constitution';
    const { editor } = mount([{ title: 'CONSTITUTION', sourceKey: key, tone: 'persona', text: 'Hello ', vars: [{ name: 'fixture.name', description: 'Name', value: 'Friend' }] }]);
    editor.insert(key, 'fixture.name', 6);
    expect(editor.text(key)).toBe('Hello {{fixture.name}}');
    expect($('.prompt-reference-label', editor.view.dom)?.textContent).toBe('fixture.name');
    ($('.prompt-reference-remove', editor.view.dom)).click();
    expect(editor.text(key)).toBe('Hello ');
    editor.setCollapsed(0, true);
    undo(editor.view);
    expect(editor.text(key)).toBe('Hello {{fixture.name}}');
    redo(editor.view);
    expect(editor.text(key)).toBe('Hello ');
  });

  it('previews current values and fallbacks in place without changing unsaved template text or undo history', () => {
    const { editor, changes } = mount([{ title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'For {{ fixture.name | Friend }}', vars: [{ name: 'fixture.name', description: 'Name', value: '' }] }]);
    editor.view.dispatch({ changes: { from: 0, insert: 'Hello! ' }, userEvent: 'input' });
    changes.clear();
    expect($('.prompt-reference-label', editor.view.dom)?.textContent).toBe('fixture.name');
    editor.setPreview('constitution', true);
    expect($('.prompt-reference-label', editor.view.dom)?.textContent).toBe('Friend');
    editor.updateVariables('constitution', [{ name: 'fixture.name', description: 'Name', value: 'Partner' }]);
    expect($('.prompt-reference-label', editor.view.dom)?.textContent).toBe('Partner');
    editor.updateVariables('constitution', [{ name: 'fixture.name', description: 'Name' }]);
    expect($('.prompt-reference-label', editor.view.dom)?.textContent).toBe('{{ fixture.name | Friend }}');
    editor.setPreview('constitution', false);
    expect($('.prompt-reference-label', editor.view.dom)?.textContent).toBe('fixture.name');
    expect(editor.text('constitution')).toBe('Hello! For {{ fixture.name | Friend }}');
    expect(changes.size).toBe(0);
    undo(editor.view);
    expect(editor.text('constitution')).toBe('For {{ fixture.name | Friend }}');
  });

  it('keeps undo at the reference that was edited instead of a stale caret in another section', () => {
    const { editor } = mount([
      { title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Identity' },
      { title: 'WORLD', sourceKey: 'worlds.fixture.envPrompt', tone: 'world', text: 'Hello {{fixture.name}}!', vars: [{ name: 'fixture.name', description: 'Name', value: 'Friend' }] },
    ]);
    editor.setCollapsed(1, false);
    const position = editor.view.state.doc.toString().indexOf('{{');
    ($('.prompt-reference-remove', editor.view.dom)).click();
    editor.undo();
    expect(editor.view.state.selection.main.head).toBe(position);
    expect(editor.text('worlds.fixture.envPrompt')).toBe('Hello {{fixture.name}}!');
    editor.view.dispatch({ selection: { anchor: 0 } });
    editor.insert('worlds.fixture.envPrompt', 'fixture.name', position);
    editor.undo();
    expect(editor.view.state.selection.main.head).toBe(position);
    editor.view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Z', code: 'KeyZ', keyCode: 90, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    expect(editor.text('worlds.fixture.envPrompt')).toBe('Hello {{fixture.name}}{{fixture.name}}!');
  });

  it('previews only the selected section and recognizes manually typed references followed by space', () => {
    const vars = [{ name: 'fixture.name', description: 'Name', value: 'Friend' }];
    const { editor } = mount([
      { title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: '{{fixture.name}}', vars },
      { title: 'WORLD', sourceKey: 'worlds.fixture.envPrompt', tone: 'world', text: '', vars },
    ]);
    editor.setCollapsed(1, false);
    for (const char of '{{fixture.name}} ') {
      editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: char }, userEvent: 'input.type' });
    }
    expect(editor.text('worlds.fixture.envPrompt')).toBe('{{fixture.name}} ');
    editor.setPreview('worlds.fixture.envPrompt', true);
    expect($$('.prompt-reference-label', editor.view.dom).map((el: Any) => el.textContent)).toEqual(['fixture.name', 'Friend']);
    editor.setPreview('worlds.fixture.envPrompt', false);
    expect($$('.prompt-reference-label', editor.view.dom).map((el: Any) => el.textContent)).toEqual(['fixture.name', 'fixture.name']);
  });

  it('restores saved sources including folded sections as one undoable edit, retaining generated text', () => {
    const { editor, changes } = mount([
      { title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Identity' },
      { title: 'WORKSPACE', tone: 'derived', text: 'files.md' },
      { title: 'WORLD', sourceKey: 'worlds.fixture.envPrompt', tone: 'world', text: 'Environment' },
    ]);
    editor.view.dispatch({ changes: { from: 0, insert: 'New ' } });
    editor.setCollapsed(2, false);
    editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: '!' } });
    editor.setCollapsed(2, true);
    const edited = editor.view.state.doc.toString();
    editor.restore(new Map([['constitution', 'Identity'], ['worlds.fixture.envPrompt', 'Environment']]));
    expect(editor.view.state.doc.toString()).toBe('Identity\nfiles.md\nEnvironment');
    expect(changes.get('constitution')).toBe('Identity');
    expect(changes.get('worlds.fixture.envPrompt')).toBe('Environment');
    expect(editor.blockGeometry()[2].collapsed).toBe(true);
    editor.undo();
    expect(editor.view.state.doc.toString()).toBe(edited);
  });

  it('draws no save state in the text', () => {
    const { editor } = mount([{ title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Identity\nVoice' }]);
    editor.view.dispatch({ changes: { from: 14, insert: '!' }, selection: { anchor: 15 } });
    const lines = $$('.cm-line', editor.view.dom);
    expect(lines.map((line) => line.textContent)).toEqual(['Identity', 'Voice!']);
    expect(lines.filter((line) => 'saveHint' in line.dataset || /\bcm-save-/.test(line.className))).toEqual([]);
  });
});

describe('sections edit as separate files', () => {
  const press = (editor: Any, key: string, mods = {}) => editor.view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', {
    key, keyCode: ({ Backspace: 8, Tab: 9, a: 65, f: 70, h: 72 } as Any)[key], bubbles: true, cancelable: true, ...mods,
  }));
  const refused = (editor: Any) => $$('[class*="cm-block-refused-"]', editor.view.dom).map((el) => el.dataset.promptSection);
  function two() {
    const mounted = mount([
      { title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Persona\n' },
      { title: 'WORLD', sourceKey: 'worlds.fixture.envPrompt', tone: 'world', text: '\nWorld' },
    ]);
    mounted.editor.setCollapsed(1, false);
    // 'Persona\n' is 0..8, the separator newline is 8..9, '\nWorld' is 9..15
    return mounted;
  }

  it('keeps a selection inside the section it starts in while the caret moves freely', () => {
    const { editor } = two();
    editor.view.dispatch({ selection: { anchor: 2, head: 13 } });
    expect(editor.view.state.selection.main).toMatchObject({ anchor: 2, head: 8 });
    editor.view.dispatch({ selection: { anchor: 13, head: 0 } });
    expect(editor.view.state.selection.main).toMatchObject({ anchor: 13, head: 9 });
    editor.view.dispatch({ selection: { anchor: 13 } });
    expect(editor.view.state.selection.main.head).toBe(13);
  });

  it('selects the caret section with Ctrl+A', () => {
    const { editor } = two();
    editor.view.dispatch({ selection: { anchor: 12 } });
    press(editor, 'a', { ctrlKey: true });
    expect(editor.view.state.selection.main).toMatchObject({ from: 9, to: 15 });
  });

  it('refuses an edit reaching across a section boundary as a whole and flashes the caret section', () => {
    const { editor, changes } = two();
    const before = editor.view.state.doc.toString();
    editor.view.dispatch({ selection: { anchor: 9 } });
    press(editor, 'Backspace');
    expect(editor.view.state.doc.toString()).toBe(before);
    expect(refused(editor)).toEqual(['1', '1']);
    // a text drag from one section into another deletes in one and inserts in the other
    editor.view.dispatch({ changes: [{ from: 0, to: 7 }, { from: 15, insert: 'Persona' }], userEvent: 'move.drop' });
    expect(editor.view.state.doc.toString()).toBe(before);
    expect(changes.size).toBe(0);
    editor.view.dispatch({ selection: { anchor: 10 } });
    press(editor, 'Backspace');
    expect(editor.text('worlds.fixture.envPrompt')).toBe('World');
  });

  describe('find box', () => {
    // 'Coo and Coo' is 0..11, 'Coo.md' 12..18, 'Hi Coo' 19..25
    function three() {
      const mounted = mount([
        { title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Coo and Coo' },
        { title: 'WORKSPACE', tone: 'derived', text: 'Coo.md' },
        { title: 'WORLD', sourceKey: 'worlds.fixture.envPrompt', tone: 'world', text: 'Hi Coo' },
      ]);
      mounted.editor.setCollapsed(1, false);
      mounted.editor.setCollapsed(2, false);
      return mounted;
    }
    const box = (editor: Any) => editor.view.dom.querySelector('.prompt-find');
    const inputs = (editor: Any) => box(editor).querySelectorAll('input');
    function typeInto(input: Any, text: string) {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const key = (target: Any, k: string, mods = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
    const selected = (editor: Any) => editor.view.state.selection.main;

    it('searches only the caret section, stepping and wrapping inside it', () => {
      const { editor } = three();
      editor.view.dispatch({ selection: { anchor: 4 } });
      press(editor, 'f', { ctrlKey: true });
      expect(box(editor).closest('.prompt-find-track').hidden).toBe(false);
      typeInto(inputs(editor)[0], 'coo');
      expect(editor.view.dom.querySelectorAll('.cm-searchMatch')).toHaveLength(2);
      // typing goes to the first match from the caret on, so the count is n/total from the first key
      expect(selected(editor)).toMatchObject({ from: 8, to: 11 });
      expect(box(editor).querySelector('.prompt-find-count').textContent).toBe('2 / 2');
      key(inputs(editor)[0], 'Enter');
      expect(selected(editor)).toMatchObject({ from: 0, to: 3 });
      expect(box(editor).querySelector('.prompt-find-count').textContent).toBe('1 / 2');
      key(inputs(editor)[0], 'Escape');
      expect(box(editor).closest('.prompt-find-track').hidden).toBe(true);
      expect(editor.view.dom.querySelectorAll('.cm-searchMatch')).toHaveLength(0);
    });

    it('replaces one match and then all matches of its own section, and keeps a query per section', () => {
      const { editor, changes } = three();
      editor.view.dispatch({ selection: { anchor: 4 } });
      press(editor, 'h', { ctrlKey: true });
      expect(box(editor).classList.contains('is-replacing')).toBe(true);
      typeInto(inputs(editor)[0], 'Coo');
      typeInto(inputs(editor)[1], 'Kit');
      key(inputs(editor)[1], 'Enter');
      expect(editor.text('constitution')).toBe('Coo and Kit');
      key(inputs(editor)[1], 'Enter', { ctrlKey: true, altKey: true });
      expect(editor.view.state.doc.toString()).toBe('Kit and Kit\nCoo.md\nHi Coo');
      expect([...changes.keys()]).toEqual(['constitution']);
      key(inputs(editor)[0], 'Escape');
      editor.view.dispatch({ selection: { anchor: 20 } });
      press(editor, 'f', { ctrlKey: true });
      expect(inputs(editor)[0].value).toBe('');
    });

    it('matches case, whole words and regular expressions from the toggles in the find field', () => {
      const { editor, changes } = mount([{ title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Coo coo Cooper' }]);
      editor.view.dispatch({ selection: { anchor: 0 } });
      press(editor, 'h', { ctrlKey: true });
      const [find, replace] = inputs(editor);
      const toggle = (label: string) => box(editor).querySelector(`[aria-label="${label}"]`);
      const count = () => box(editor).querySelector('.prompt-find-count');
      typeInto(find, 'coo');
      expect(count().textContent).toBe('1 / 3');
      toggle(S.findMatchCase).click();
      expect(toggle(S.findMatchCase).getAttribute('aria-pressed')).toBe('true');
      expect(count().textContent).toBe('1 / 1');
      toggle(S.findMatchCase).click();
      toggle(S.findWholeWord).click();
      expect(count().textContent).toBe('2 / 2');
      toggle(S.findWholeWord).click();
      typeInto(find, 'zz');
      expect([count().textContent, count().title]).toEqual(['0 / 0', S.findNone]);
      toggle(S.findRegexp).click();
      typeInto(find, '(');
      expect([count().title, find.getAttribute('aria-invalid')]).toEqual([S.findInvalid, 'true']);
      typeInto(find, '(C)oo(\w*)');
      typeInto(replace, '$1-$2');
      key(replace, 'Enter', { ctrlKey: true, altKey: true });
      expect(editor.text('constitution')).toBe('C- c- C-per');
      expect(changes.size).toBe(1);
    });

    it('leaves Enter and unfinished text to an input method, skips empty matches and closes when its section folds', () => {
      const { editor } = three();
      editor.view.dispatch({ selection: { anchor: 4 } });
      press(editor, 'f', { ctrlKey: true });
      const find = inputs(editor)[0];
      find.value = 'co';
      find.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
      expect(editor.view.dom.querySelectorAll('.cm-searchMatch')).toHaveLength(0);
      find.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      expect(editor.view.dom.querySelectorAll('.cm-searchMatch')).toHaveLength(2);
      const caret = selected(editor).from;
      key(find, 'Enter', { isComposing: true });
      expect(selected(editor).from).toBe(caret);
      box(editor).querySelector(`[aria-label="${S.findRegexp}"]`).click();
      typeInto(find, 'x*');
      expect(box(editor).querySelector('.prompt-find-count').textContent).toBe('0 / 0');
      editor.setCollapsed(0, true);
      return Promise.resolve().then(() => expect(box(editor).closest('.prompt-find-track').hidden).toBe(true));
    });

    it('finds a variable chip as one whole match and never replaces inside it', () => {
      const { editor } = mount([{
        title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'name {{fixture.name}} name',
        vars: [{ name: 'fixture.name', description: 'Name', value: 'Friend' }],
      }]);
      editor.view.dispatch({ selection: { anchor: 0 } });
      press(editor, 'h', { ctrlKey: true });
      // 'name' twice inside the chip counts once, as the chip 5..21
      typeInto(inputs(editor)[0], 'name');
      expect(box(editor).querySelector('.prompt-find-count').textContent).toBe('1 / 3');
      key(inputs(editor)[0], 'Enter');
      expect(selected(editor)).toMatchObject({ from: 5, to: 21 });
      // replacing on the chip moves on to the next match
      typeInto(inputs(editor)[1], 'nick');
      key(inputs(editor)[1], 'Enter');
      expect(editor.text('constitution')).toBe('name {{fixture.name}} name');
      expect(selected(editor)).toMatchObject({ from: 22, to: 26 });
      key(inputs(editor)[1], 'Enter', { ctrlKey: true, altKey: true });
      expect(editor.text('constitution')).toBe('nick {{fixture.name}} nick');
      // a match running from text into a chip is one match, marked on its text and on the chip, and is not replaced
      typeInto(inputs(editor)[0], 'k {{fix');
      expect(box(editor).querySelector('.prompt-find-count').textContent).toBe('1 / 1');
      expect(selected(editor)).toMatchObject({ from: 3, to: 21 });
      const marks = $$('.cm-searchMatch', editor.view.dom);
      expect(marks.map((el) => !!el.querySelector('.prompt-reference'))).toEqual([false, true]);
      key(inputs(editor)[1], 'Enter', { ctrlKey: true, altKey: true });
      expect(editor.text('constitution')).toBe('nick {{fixture.name}} nick');
    });

    it('offers no replacing in a read-only section', () => {
      const { editor } = three();
      editor.view.dispatch({ selection: { anchor: 14 } });
      press(editor, 'h', { ctrlKey: true });
      expect(box(editor).classList.contains('is-readonly')).toBe(true);
      expect(box(editor).classList.contains('is-replacing')).toBe(false);
    });
  });

  it('completes a variable reference after {{ from the variables the section declares', async () => {
    const { editor } = mount([{
      title: 'CONSTITUTION', sourceKey: 'constitution', tone: 'persona', text: 'Hi {{fix',
      vars: [{ name: 'fixture.name', description: 'Name', value: 'Friend' }, { name: 'fixture.the-time', description: 'Time', value: 'now' }],
    }]);
    editor.view.dispatch({ selection: { anchor: 8 } });
    startCompletion(editor.view);
    await vi.waitFor(() => expect(currentCompletions(editor.view.state).map((c) => c.label)).toEqual(['fixture.name', 'fixture.the-time']));
    // the list ignores acceptance for its interaction delay (75 ms) after it opens
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Tab takes the highlighted variable like Enter
    press(editor, 'Tab');
    expect(editor.text('constitution')).toBe('Hi {{fixture.name}}');
  });

  it('puts the description card beside the highlighted row, always on one side, inside the space', () => {
    const space = { left: 8, top: 8, right: 992, bottom: 792 };
    const rect = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
    const list = rect(300, 200, 180, 220);
    // rows start inside the tooltip's 1px border and the list's 4px padding
    const row = (n: number) => rect(300, 205 + 23 * n, 180, 23);
    const card = (width: number, height = 60) => rect(0, 0, width, height);
    // the first row's card is flush with the list's top edge; later rows' cards follow the row
    expect(positionInfo(null as Any, list, row(0), card(260), space)).toEqual({ style: 'top:-1px; max-width:260px; max-height:200px', class: 'cm-completionInfo-right' });
    expect(positionInfo(null as Any, list, row(2), card(260), space).style).toBe('top:45px; max-width:260px; max-height:200px');
    // the side depends on the room, not on how wide this row's text is
    const narrowRight = { ...space, right: 688 };
    expect(positionInfo(null as Any, list, row(0), card(80), narrowRight).class).toBe('cm-completionInfo-left');
    expect(positionInfo(null as Any, list, row(0), card(260), narrowRight).class).toBe('cm-completionInfo-left');
    // near the bottom the card rises just enough to stay inside; a tall one scrolls inside 200px
    expect(positionInfo(null as Any, rect(300, 700, 180, 80), rect(300, 760, 180, 23), card(260), space).style).toBe('top:31px; max-width:260px; max-height:200px');
    expect(positionInfo(null as Any, list, row(0), card(260, 400), { ...space, top: 150, bottom: 300 }).style).toBe('top:-51px; max-width:260px; max-height:150px');
    // too little room on either side: under the list
    expect(positionInfo(null as Any, rect(60, 200, 180, 220), row(0), card(260), { ...space, right: 300 })).toMatchObject({ class: 'cm-completionInfo-below' });
  });

  it('indents at the caret with Tab and outdents the selected lines with Shift+Tab', () => {
    const { editor } = two();
    editor.view.dispatch({ selection: { anchor: 10 } });
    press(editor, 'Tab');
    expect(editor.text('worlds.fixture.envPrompt')).toBe('\n  World');
    editor.view.dispatch({ selection: { anchor: 11, head: 17 } });
    press(editor, 'Tab', { shiftKey: true });
    expect(editor.text('worlds.fixture.envPrompt')).toBe('\nWorld');
  });
});
