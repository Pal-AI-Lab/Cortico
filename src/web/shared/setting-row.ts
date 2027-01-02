/**
 * 设置行:名称和说明在左边,控件靠右边缘。设置页、配置页和各扩展的面板共用;样式见 styles.css 的 `.setrow`。
 */
import type { WebUi, WebUiCheckbox } from './client-panel.ts';

export interface SettingRow { row: HTMLElement; name: HTMLLabelElement; notes: HTMLElement; control: HTMLElement }

/** 空的说明不画。 */
export function settingRow(ui: Pick<WebUi, 'h'>, name: string, control: readonly Node[], notes: readonly string[] = []): SettingRow {
  const row = ui.h('div', 'setrow');
  const text = ui.h('div', 'settext');
  const nameEl = ui.h('label', 'setlabel', name);
  const notesEl = ui.h('div', 'setnotes');
  const controlEl = ui.h('div', 'setcontrol');
  for (const note of notes) if (note) notesEl.appendChild(ui.h('p', 'setnote', note));
  controlEl.append(...control);
  text.append(nameEl, notesEl);
  row.append(text, controlEl);
  return { row, name: nameEl, notes: notesEl, control: controlEl };
}

/** 一项开或关的设置。勾选框自己不带文字,由行的名称说明;点名称也能切换。 */
export function switchRow(ui: Pick<WebUi, 'h'>, name: string, box: WebUiCheckbox, notes: readonly string[] = []): SettingRow {
  const made = settingRow(ui, name, [box.el], notes);
  asSwitch(made, box.input);
  return made;
}

/** 把行的名称与它的开关连起来。各扩展的包各有一份本模块,编号用随机数才不会相撞。 */
export function asSwitch(made: SettingRow, input: HTMLInputElement): void {
  input.id = `set-${Math.random().toString(36).slice(2)}`;
  input.setAttribute('role', 'switch');
  made.name.htmlFor = input.id;
  made.row.className += ' is-switch';
}
