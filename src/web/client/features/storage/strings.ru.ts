import type { en } from './strings.ts';

const pluralRules = new Intl.PluralRules('ru');
const plural = (n: number, one: string, few: string, many: string) => {
  const form = pluralRules.select(n);
  return form === 'one' ? one : form === 'many' ? many : few;
};

export const S: Partial<typeof en> = {
  sectionDisk: 'На диске',
  sectionMemory: 'Только в памяти (очищается при перезапуске)',
  nukeAll: 'Очистить все данные',
  clear: 'Очистить',
  dangerTitle: (label: string) => `Опасно: ${label}`,
  dangerBody: (note: string) => `${note}\n\nОчистить безвозвратно?`,
  clearTitle: (label: string) => `Очистить «${label}»?`,
  cleared: 'Очищено',
  clearFailed: (err: string) => 'Не удалось очистить: ' + err,
  nukeBody: 'Очищает всё перечисленное ниже, включая данные с других страниц. Отменить нельзя.',
  partialFailed: (keys: string) => 'Частичный сбой: ' + keys,
  nukedAll: (count: number) => `Всё очищено (${count} ${plural(count, 'элемент', 'элемента', 'элементов')})`,
  nukeFailed: (err: string) => 'Не удалось очистить: ' + err,
  noList: '(На сервере не подключён список хранилища)',
  empty: 'На этой странице нет элементов хранилища',
  loadFailed: (err: string) => 'Не удалось загрузить список хранилища: ' + err,
  loading: 'Загрузка…',
};
