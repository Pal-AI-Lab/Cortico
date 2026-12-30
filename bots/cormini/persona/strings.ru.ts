import type { webUiEn, panelEn, configEn } from './strings.ts';

const pluralRules = new Intl.PluralRules('ru');
const plural = (n: number, one: string, few: string, many: string) => {
  const form = pluralRules.select(n);
  return form === 'one' ? one : form === 'many' ? many : few;
};

export const webUiText: Partial<typeof webUiEn> = {
  orientation: 'Способ существования Persona и пояснения о её метапознании.',
  constitution: 'Долгосрочные принципы Persona. Изменения вступают в силу после перезагрузки системного префикса или с началом нового контекста.',
  memoryNote: 'Соглашения о памяти: как хранятся файлы бота и когда они всплывают сами.',
  workspaceLabel: 'Рабочая область (файлы памяти, которые бот написал сам)',
  workspaceNote: 'Удаляет все файлы рабочей области, кроме конституции, без возможности восстановления. Конституция и контрольные точки личности сохраняются.',
  workspaceStat: (n: number) => `${n} ${plural(n, 'файл', 'файла', 'файлов')} (кроме конституции)`,
  workspaceCleared: (n: number) => `${plural(n, 'Удалён', 'Удалено', 'Удалено')} ${n} ${plural(n, 'файл', 'файла', 'файлов')} рабочей области; конституция не затронута`,
  firstTurnUser: 'Первый ход: ввод пользователя',
  firstTurnUserDesc: 'Сообщение пользователя в синтезированном первом ходе. Если оно или ответ пусты, ход целиком не внедряется.',
  firstTurnThinking: 'Первый ход: рассуждение',
  firstTurnThinkingDesc: 'Размышление перед ответом ассистента в синтезированном первом ходе; оставьте пустым, чтобы его не было. Провайдеры моделей с протоколом openai-responses-compat его не получают.',
  firstTurnReply: 'Первый ход: ответ',
  firstTurnReplyDesc: 'Текст ответа ассистента в синтезированном первом ходе.',
};
export const panelText: Partial<typeof panelEn> = {
  workspace: 'Рабочая область',
  workspaceDesc: 'При сохранении создаётся коммит в Git-репозитории рабочей области от имени operator.',
  history: 'История версий',
  saved: 'Сохранено',
  removed: 'Удалено',
  renamed: 'Переименовано',
  committed: (done: string, hash: string) => `${done}, коммит ${hash}`,
  notCommitted: (done: string) => `${done} (в git не закоммичено: нет изменений или git недоступен)`,
  missingArg: (what: string) => `Не указано: ${what}`,
  movedOrDeleted: 'Файл перемещён или удалён',
  changedBeforeSave: 'Файл изменён в другом месте; перезагрузите его перед сохранением',
  changedBeforeRemove: 'Файл изменён в другом месте; перезагрузите его перед удалением',
  changedBeforeRename: 'Файл изменён в другом месте; перезагрузите его перед переименованием',
  fileMissing: (path: string) => `Файл не существует: ${path}`,
  isDirectory: (path: string) => `${path} — это папка, а не файл`,
  tooLargeToPreview: 'Файл больше 1MB, предпросмотр не показывается',
  binaryFile: 'Двоичный файл, предпросмотр не показывается',
  contentNotString: 'content должен быть строкой',
  nulInText: 'Текст не должен содержать символы NUL',
  tooLargeToSave: 'Файл больше 1MB и не сохранён',
  nameTaken: 'Файл с таким именем уже существует',
  unknownMethod: (panel: string, method: string) => `Неизвестный метод панели: ${panel}.${method}`,
  unknownPanel: (panel: string) => `Неизвестная панель: ${panel}`,
  pathRefused: (path: string) => `Этот путь использовать нельзя: ${path}`,
  pathHidden: (path: string) => `Имена, начинающиеся с точки, использовать нельзя: ${path}`,
  pathRealName: (path: string) => `Настоящее имя на диске другое, укажите: ${path}`,
  gitUnavailable: 'Git недоступен',
  badRevision: (rev: string) => `Неверный формат ревизии: ${rev}`,
  badCheckpointName: (name: string) => `В имени контрольной точки допустимы только буквы, цифры, подчёркивания, точки, дефисы и китайские иероглифы: ${name}`,
  checkpointExists: (name: string) => `Контрольная точка уже существует: ${name}`,
  baselineKept: 'checkpoint0 — исходное состояние, удалить его нельзя',
  checkpointMissing: (name: string) => `Такой контрольной точки нет: ${name}`,
};

export const configText: Partial<typeof configEn> = {
  title: 'Контекст и передача',
  description: 'Окно модели и предел вывода за один ответ настраиваются на странице «Подключения к моделям». Когда контекст достигает жёсткого предела модели, Core принудительно выполняет передачу.',
  maxTokens: 'Бюджет этапа контекста',
  maxTokensDesc: 'Когда контекст превышает долю мягкого порога от этого бюджета, сначала приходит предупреждение. Если к концу следующего пакета он всё ещё превышен, выполняется передача.',
  keepRatio: 'Доля для передачи',
  keepRatioDesc: 'Бюджет токенов заметки о передаче = бюджет этапа × эта доля. Заметка сохраняет самое свежее содержимое; более ранние части остаются только в виде счётчиков.',
  softRatio: 'Доля мягкого порога',
  softRatioDesc: 'Порог предупреждения контекста = бюджет этапа × эта доля.',
  firstTurn: 'Синтетический первый ход',
  firstTurnDesc: 'Каждый запрос начинается с первого хода, который не записывается в сессию. Если он пуст, ничего не отправляется.',
};
