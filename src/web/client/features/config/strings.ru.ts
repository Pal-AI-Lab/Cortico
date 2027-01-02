import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  loading: 'Загрузка…',
  optionCurrent: '(текущее)',
  ownerPersona: 'Persona',
  chooseFile: 'Выбрать файл',
  chooseDirectory: 'Выбрать папку',
  recommendedDir: (dir: string) => `Рекомендуемая папка: ${dir}`,
  download: 'Скачать',
  on: 'Включено',
  autoSaves: 'Изменения сохраняются автоматически.',
  saved: 'Сохранено',
  worldRestartPending: 'Часть изменений вступит в силу после перезапуска World.',
  leaveBlank: 'Оставьте пустым',
  saving: 'Сохранение…',
  unsaved: 'Не сохранено',
  saveFailed: (err: string) => 'Ошибка: ' + err,
  emptyDefault: 'На этой странице нет параметров.',
  noSchema: 'Параметры не заданы.',
  restartWorld: 'Вступит в силу после перезапуска World',
  restartProcess: 'Вступит в силу после перезапуска',
  loadFailed: (err: string) => 'Не удалось загрузить конфигурацию: ' + err,
};
