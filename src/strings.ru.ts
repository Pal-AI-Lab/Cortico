import type { botEn, assemblyEn } from './strings.ts';

const pluralRules = new Intl.PluralRules('ru');
const plural = (n: number, one: string, few: string, many: string) => {
  const form = pluralRules.select(n);
  return form === 'one' ? one : form === 'many' ? many : few;
};

export const botText: Partial<typeof botEn> = {
  noFile: 'Нет файла',
  joint: ', ',
  storage: {
    events: {
      label: 'События (этот запуск)',
      note: 'Записи прежних запусков сохраняются.',
      stat: (n: number) => `${n} ${plural(n, 'запись', 'записи', 'записей')}`,
      cleared: (n: number) => `Очищено событий этого запуска: ${n}`,
    },
    session: {
      label: 'Текущий разговор',
      note: 'Очищает разговор и начинает новый. Память и записи событий сохраняются. Если сейчас идёт ответ, очистка дождётся его окончания.',
      stat: (n: number, ktok: number) => `${n} ${plural(n, 'запись', 'записи', 'записей')}, около ${ktok}k token`,
      cleared: 'Разговор очищен и начат заново',
    },
    runlog: {
      label: 'Журнал запуска (этот запуск)',
      note: 'Журналы прежних запусков сохраняются.',
      cleared: 'Журнал запуска очищен',
    },
    usage: {
      label: 'Записи о расходе',
      note: '«Расход и затраты» начнёт считать с нуля.',
      stat: (n: number) => `${n} ${plural(n, 'запись', 'записи', 'записей')}`,
      cleared: (n: number) => `Очищено записей о расходе: ${n}`,
    },
    toolcalls: {
      label: 'Вызовы инструментов (этот запуск)',
      note: 'Результаты инструментов в текущем разговоре сохраняются.',
      stat: (n: number) => `${n} ${plural(n, 'запись', 'записи', 'записей')}`,
      cleared: 'Вызовы инструментов очищены',
    },
    state: {
      label: 'Состояние работы',
      note: 'Очищает состояние личности, время последней передачи контекста и записи о повторных сбоях модели. Показ и скрытие World не меняются.',
      stat: (n: number, last: string | null) => `Записей состояния личности: ${n}, ${last ? `последняя передача контекста ${last}` : 'передач контекста не было'}`,
      cleared: 'Состояние работы сброшено',
    },
    wakes: {
      label: 'Таймеры',
      note: 'Отменяет все таймеры без уведомления.',
      stat: (n: number) => `Ожидают срабатывания: ${n}`,
      cleared: (n: number) => `Отменено таймеров: ${n}`,
    },
    tracker: {
      label: 'Статистика сессий',
      note: 'Расход и попадания в кэш считаются с нуля. Текущие сессии не затрагиваются.',
      stat: (n: number) => `${n} ${plural(n, 'сессия', 'сессии', 'сессий')}`,
      cleared: 'Статистика сессий обнулена',
    },
    pending: {
      label: 'Ожидающие события',
      note: 'Отбрасывает ещё не обработанные события, перезапуск их не вернёт. Записи событий сохраняются, как и немногие события, содержимое которых создаётся только при обработке.',
      stat: (n: number) => `Ожидают обработки: ${n}`,
      cleared: (n: number) => `Отброшено ожидающих событий: ${n}`,
    },
    media: {
      label: 'Вложения',
      note: 'Удаляет все изображения и аудио. Разговоры и записи событий сохраняются, от вложений остаётся только текстовое описание.',
      stat: (n: number) => `${n} ${plural(n, 'файл', 'файла', 'файлов')}`,
      cleared: (n: number) => `Удалено вложений: ${n}`,
    },
  },
  config: {
    unknownGroup: (id: string) => `Нет такой группы настроек: ${id}`,
    updated: (title: string, file: string) => `${title}: обновлено и записано в ${file}`,
  },
  prompts: {
    unknown: (key: string) => `Неизвестный шаблон промпта: ${key}`,
    packageReadOnly: (title: string) => `${title}: шаблон пакета расширения, только для чтения`,
    conflict: (title: string) => `${title}: изменено в другом месте; перезагрузите перед сохранением`,
    saved: (title: string) => `Сохранено: ${title}`,
    savedOverride: (title: string) => `Сохранено переопределение развёртывания для ${title}`,
    notEnvPrompt: (title: string) => `У ${title} нет шаблона по умолчанию для восстановления`,
    alreadyDefault: (title: string) => `${title} уже использует значение World по умолчанию`,
    reset: (title: string) => `Удалено переопределение развёртывания для ${title}`,
  },
  visibility: {
    shown: (label: string) => `${label} снова виден агенту. Доставка событий возобновлена; его сегмент префикса и инструменты вернутся после перезагрузки префикса.`,
    hidden: (label: string) => `${label} теперь скрыт от агента. Новые события больше не пробуждают агента (но по-прежнему сохраняются); его сегмент префикса и инструменты будут убраны после перезагрузки префикса.`,
    prefixReloaded: (kept: number) => `Системный префикс и таблица инструментов перезагружены; сохранено сообщений текущей сессии: ${kept}`,
  },
  shutdown: {
    pause: 'Приостановить доставку событий',
    extensions: 'Дождаться окончания установки или удаления расширений',
    worlds: 'Остановить World',
    core: 'Остановить Persona',
    modulesTimedOut: 'Истекло время остановки World',
    stepTimedOut: (seconds: number) => `Истекло время ожидания (${seconds} с)`,
    externalState: (worldId: string) => `Внешнее состояние ${worldId}`,
    stopIncomplete: (detail: string) => `Остановка World не завершена, поэтому кэшированную внешнюю проверку использовать нельзя: ${detail}`,
    cacheReadFailed: (detail: string) => `Не удалось прочитать кэшированную проверку выключения: ${detail}`,
    manualCheck: 'Проверьте, остановлен ли соответствующий внешний сервис.',
    llm: 'Остановить экземпляры провайдеров',
    flush: 'Сохранить состояние Core',
    web: 'Закрыть WebUI',
    summarySkipped: 'Локальные шаги выключения выполнены не полностью',
    summaryComplete: 'Локальное выключение завершено: все шаги выполнены',
    summaryUnverified: (items: string[]) => `Локальное выключение завершено, но завершение внешнего состояния не подтверждено: ${items.join(', ')} (нужна ручная проверка)`,
  },
  storagePartGone: (world: string, key: string) => `Элемент хранилища ${key} у ${world} отсутствует в текущем экземпляре`,
  panelNoInvoke: (panel: string) => `Нет обработчика данных панели: ${panel}`,
  panelNoStream: (panel: string) => `Нет потока панели: ${panel}`,
};

export const assemblyText: Partial<typeof assemblyEn> = {
  constructFailed: (detail: string) => `Ошибка создания: ${detail}`,
  startFailed: (detail: string) => `Ошибка запуска: ${detail}`,
  readFailed: (detail: string) => `Ошибка чтения: ${detail}`,
  instanceIdMismatch: (instanceId: string, definitionId: string) => `Id экземпляра «${instanceId}», который вернул create(), не совпадает с id определения «${definitionId}»; id экземпляра World должен совпадать с id определения`,
  notImplemented: 'Реализация этого World локально не найдена.',
  unknownWorld: (id: string) => `Неизвестный World: ${id}`,
  alreadyRunning: (label: string) => `${label}: уже включено`,
  prebuilt: (label: string) => `${label}: готовый экземпляр, он не активируется через сборку`,
  activated: (label: string, id: string) => `${label} (${id}): включено`,
  deactivated: (label: string, id: string) => `${label} (${id}): отключено`,
  notActive: (label: string) => `${label}: не активно, перезапускать нечего`,
  restarted: (label: string) => `${label}: перезапущено`,
  toolClash: (self: string, other: string, names: string[]) => `У World ${self} и World ${other} совпадают имена инструментов, подключение ${self} отклонено: ${names.join(', ')}`,
  toolReserved: (names: string[]) => `Имена инструментов уже заняты Core или Persona, подключение отклонено: ${names.join(', ')}`,
  unbound: 'Слой сборки ещё не привязан к core',
};
