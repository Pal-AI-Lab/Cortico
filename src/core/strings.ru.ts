import type { coreGroupEn, validationEn } from './strings.ts';

export const coreGroupText: Partial<typeof coreGroupEn> = {
  title: 'Пакетирование событий, рассуждения и журнал',
  description: '',
  displayName: {
    title: 'Отображаемое имя',
    description: 'Используется в заголовке WebUI и как имя отправителя в сообщениях бота. WebUI обновляется сразу, работающий World — после перезапуска.',
  },
  quietGap: {
    title: 'Окно тишины',
    description: 'Доставка через это время после последнего события. При достижении предела по времени или размеру — раньше.',
  },
  minBatchAge: {
    title: 'Минимальное время пакета',
    description: 'Ожидание не меньше этого времени после первого события. Пределы по времени и размеру имеют приоритет.',
  },
  maxBatchAge: {
    title: 'Максимальное время пакета',
    description: 'Ограничивает задержку пакетирования этим временем от первого элемента.',
  },
  maxBatchSize: {
    title: 'Максимальный размер пакета',
    suffix: 'элем.',
    description: 'Доставка, как только внешние события и кандидаты достигают этого числа. Не считаются те, чей текст создаётся позже, и те, что лишь сопровождают пакет.',
  },
  keepPastThinking: {
    title: 'Сохранять прошлые рассуждения',
    description: 'Если включено, провайдер может передавать совместимые прошлые рассуждения. Если выключено, запросы их не содержат. Сохранённые сессии не меняются.',
  },
  cancelRetryWaitOnProviderSwitch: {
    title: 'Завершать ожидание повтора при смене провайдера',
    description: 'Если включено, при смене провайдера запрос, ждущий повтора, сразу переходит к новому. Запрос, который сейчас генерирует ответ, не затрагивается.',
  },
  logFile: {
    title: 'Порог записи журнала в файл',
    description: 'Записи ниже этого уровня не пишутся в data/runs/<run>/log.jsonl.',
  },
  logStdout: {
    title: 'Порог вывода журнала',
    description: 'Записи ниже этого уровня не выводятся в стандартный вывод.',
  },
  logAreas: {
    title: 'Пороги записи в файл по областям',
    description: '`область=уровень` через запятую, например `core.loop=trace,console=warn`. Поддерживается `.*`. Применяется самое длинное совпадение. Для остальных областей действует порог по умолчанию.',
  },
};

export const validationText: Partial<typeof validationEn> = {
  notNumber: (label: string) => `${label}: должно быть числом`,
  below: (label: string, min: number) => `${label}: не может быть меньше ${min}`,
  above: (label: string, max: number) => `${label}: не может быть больше ${max}`,
  notInEnum: (label: string, options: string) => `${label}: допустимые значения ${options}`,
  needsPair: (label: string) => `${label}: нужны два числа`,
  first: (label: string) => `${label} (первое значение)`,
  second: (label: string) => `${label} (второе значение)`,
  pairOrder: (label: string) => `${label}: первое значение не может быть больше второго`,
  empty: (label: string) => `${label}: не может быть пустым`,
  unknownKeys: (group: string, keys: string, declared: string) => `Группа настроек ${group} не объявляет ${keys}; доступные для записи ключи: ${declared}`,
  didYouMean: (key: string, path: string) => `${key} (возможно, ${path}?)`,
};
