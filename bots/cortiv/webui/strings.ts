import { pick, type Language } from 'cortico/core/language.ts';
import { zhHant } from './strings.zh-Hant.ts';
import { ja } from './strings.ja.ts';
import { ko } from './strings.ko.ts';
import { fr } from './strings.fr.ts';
import { de } from './strings.de.ts';
import { es419 } from './strings.es-419.ts';
import { ptBR } from './strings.pt-BR.ts';
import { it } from './strings.it.ts';
import { ru } from './strings.ru.ts';

const zh = {
  templateBlank: '空白',
  templateNote: '笔记',
  templateViewer: '人物档案',
  loading: '读取记忆概览…',
  failed: (err: string) => `记忆概览不可用：${err}`,
  workspaceTitle: '工作区',
  workspaceDesc: 'bot 自己写的记忆文件。人物档案在 viewers/ 下按来源分目录，宪法是长期原则。',
  files: '文件',
  filesUnit: '个',
  archives: '人物档案',
  archivesUnit: '份',
  constitution: '宪法',
  charsUnit: '字',
  empty: 'workspace/ 是空的。',
  viewersDesc: '首行是一句话摘要，本 session 首次出现时会自动唤起。点开“工作区”可以改任何一份。',
  noArchives: '还没有人物档案。',
  colArchive: '档案',
  colSummary: '首行摘要',
  emptySummary: '（空）',
  truncated: (n: number) => `只列出前 ${n} 份，全部都在工作区里。`,
  noteTitle: '记忆约定',
  noteDesc: '前缀里那一段机制说明，不是花名册。',
};
export const en: typeof zh = {
  templateBlank: 'Blank',
  templateNote: 'Note',
  templateViewer: 'Person file',
  loading: 'Reading the memory overview…',
  failed: (err: string) => `Memory overview unavailable: ${err}`,
  workspaceTitle: 'Workspace',
  workspaceDesc: 'Memory files the bot wrote itself. Person files are under viewers/, in one folder per source; the constitution holds the long-term principles.',
  files: 'Files',
  filesUnit: '',
  archives: 'Person files',
  archivesUnit: '',
  constitution: 'Constitution',
  charsUnit: 'characters',
  empty: 'workspace/ is empty.',
  viewersDesc: 'The first line is a one-sentence summary, recalled automatically the first time the person appears in a session. Any of them can be edited under Workspace.',
  noArchives: 'There are no person files yet.',
  colArchive: 'File',
  colSummary: 'First-line summary',
  emptySummary: '(empty)',
  truncated: (n: number) => `Only the first ${n} are listed; all of them are in the workspace.`,
  noteTitle: 'Memory conventions',
  noteDesc: 'The passage in the prefix that explains how memory works. It is not a list of people.',
};
export type Text = typeof zh;
export const memoryText = (language: Language): Text => pick(language, {
  zh, en, 'zh-Hant': zhHant, ja, ko, fr, de, 'es-419': es419, 'pt-BR': ptBR, it, ru,
});
