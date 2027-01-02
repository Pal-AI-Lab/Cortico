import { pick, type Language } from './language.ts';
import { coreGroupText as coreGroupZhHant, validationText as validationZhHant } from './strings.zh-Hant.ts';
import { coreGroupText as coreGroupJa, validationText as validationJa } from './strings.ja.ts';
import { coreGroupText as coreGroupKo, validationText as validationKo } from './strings.ko.ts';
import { coreGroupText as coreGroupFr, validationText as validationFr } from './strings.fr.ts';
import { coreGroupText as coreGroupDe, validationText as validationDe } from './strings.de.ts';
import { coreGroupText as coreGroupEs419, validationText as validationEs419 } from './strings.es-419.ts';
import { coreGroupText as coreGroupPtBR, validationText as validationPtBR } from './strings.pt-BR.ts';
import { coreGroupText as coreGroupIt, validationText as validationIt } from './strings.it.ts';
import { coreGroupText as coreGroupRu, validationText as validationRu } from './strings.ru.ts';

/** Core 配置组的标题与说明。 */
const coreGroupZh = {
  title: "事件合批、推理与日志",
  description: "",
  language: {
    title: '语言',
    description: 'WebUI 默认的语言；World 给模型看的文字也按它选。浏览器里选过语言的以浏览器的为准。',
  },
  displayName: {
    title: '展示名',
    description: 'WebUI 标题和 bot 发出的消息用这个名字。WebUI 立即更新，运行中的 World 重启后更新。',
  },
  quietGap: {
    title: '安静窗口',
    description: '最后一个事件到达后等这么久再投递。达到时限或数量上限时会提前。',
  },
  minBatchAge: {
    title: "最短合批时间",
    description: '第一个事件到达后至少等这么久。时限和数量上限优先。',
  },
  maxBatchAge: {
    title: "最长合批时间",
    description: '从第一个事件到达起，最多等这么久。',
  },
  maxBatchSize: {
    title: '单批上限',
    suffix: '条',
    description: '外部事件和候选达到这个数量就立即投递。延迟生成正文的和随批附带的不计。',
  },
  cancelRetryWaitOnProviderSwitch: {
    title: '切换供应商时结束重试等待',
    description: '开启后，更换供应商时，等待重试的请求立即改用新供应商。正在生成的请求不受影响。',
  },
  logFile: {
    title: '日志落盘门槛',
    description: "低于此级别的记录不写入 data/runs/<run>/log.jsonl。",
  },
  logStdout: {
    title: '日志打印门槛',
    description: '低于这一级的记录不打印到标准输出。',
  },
  logAreas: {
    title: '按区域覆盖落盘门槛',
    description: '用逗号分隔“区域=级别”，如 `core.loop=trace,WebUI=warn`，支持 `.*`。匹配最长的一条生效，没有匹配的用默认门槛。',
  },
};
export const coreGroupEn: typeof coreGroupZh = {
  title: "Event batching, reasoning and logging",
  description: "",
  language: {
    title: 'Language',
    description: 'The WebUI\'s default language; Worlds also choose the text the model reads by it. A language picked in a browser wins there.',
  },
  displayName: {
    title: 'Display name',
    description: "Used for the WebUI title and as the sender name on the bot's messages. The WebUI updates at once, a running World after it restarts.",
  },
  quietGap: {
    title: 'Quiet window',
    description: 'Deliver this long after the last event arrives. Reaching the time or size limit delivers earlier.',
  },
  minBatchAge: {
    title: 'Minimum batch age',
    description: 'Wait at least this long after the first event arrives. The time and size limits take precedence.',
  },
  maxBatchAge: {
    title: "Maximum batch age",
    description: 'Wait at most this long from the first event.',
  },
  maxBatchSize: {
    title: 'Batch size limit',
    suffix: 'items',
    description: 'Deliver at once when external events and candidates reach this count. Events whose text is generated later, or that only ride along with a batch, are not counted.',
  },
  cancelRetryWaitOnProviderSwitch: {
    title: 'End the retry wait on a provider switch',
    description: 'When on, switching providers moves a request that is waiting to retry to the new provider at once. A request that is generating is not affected.',
  },
  logFile: {
    title: 'Log file threshold',
    description: "Records below this level are not written to data/runs/<run>/log.jsonl.",
  },
  logStdout: {
    title: 'Log print threshold',
    description: 'Records below this level are not printed to standard output.',
  },
  logAreas: {
    title: 'Per-area file threshold overrides',
    description: 'Comma-separated `area=level`, such as `core.loop=trace,WebUI=warn`. `.*` is supported. The longest match applies. Areas without a match use the default threshold.',
  },
};
export const coreGroupText = (language: Language) => pick(language, {
  zh: coreGroupZh, en: coreGroupEn, 'zh-Hant': coreGroupZhHant, ja: coreGroupJa, ko: coreGroupKo,
  fr: coreGroupFr, de: coreGroupDe, 'es-419': coreGroupEs419, 'pt-BR': coreGroupPtBR,
  it: coreGroupIt, ru: coreGroupRu,
});

/** 校验回执的措辞。`label` 是声明方给的 title,已经是当前语言。 */
const validationZh = {
  notNumber: (label: string) => `${label} 必须是数值`,
  below: (label: string, min: number) => `${label} 不能小于 ${min}`,
  above: (label: string, max: number) => `${label} 不能大于 ${max}`,
  notInEnum: (label: string, options: string) => `${label} 只能是 ${options}`,
  tooMany: (label: string, max: number) => `${label} 最多选 ${max} 个`,
  needsPair: (label: string) => `${label} 需要两个数`,
  first: (label: string) => `${label} 第一项`,
  second: (label: string) => `${label} 第二项`,
  pairOrder: (label: string) => `${label} 的第一项不能大于第二项`,
  empty: (label: string) => `${label} 不能为空`,
  unknownKeys: (group: string, keys: string, declared: string) => `配置组 ${group} 没有声明 ${keys}；可写的键：${declared}`,
  didYouMean: (key: string, path: string) => `${key}（是否指 ${path}）`,
};
export const validationEn: typeof validationZh = {
  notNumber: (label: string) => `${label} must be a number`,
  below: (label: string, min: number) => `${label} cannot be less than ${min}`,
  above: (label: string, max: number) => `${label} cannot be greater than ${max}`,
  notInEnum: (label: string, options: string) => `${label} must be one of ${options}`,
  tooMany: (label: string, max: number) => `${label}: pick at most ${max}`,
  needsPair: (label: string) => `${label} needs two numbers`,
  first: (label: string) => `${label} (first)`,
  second: (label: string) => `${label} (second)`,
  pairOrder: (label: string) => `${label}: the first value cannot exceed the second`,
  empty: (label: string) => `${label} cannot be empty`,
  unknownKeys: (group: string, keys: string, declared: string) => `Setting group ${group} does not declare ${keys}; writable keys: ${declared}`,
  didYouMean: (key: string, path: string) => `${key} (did you mean ${path}?)`,
};
export const validationText = (language: Language) => pick(language, {
  zh: validationZh, en: validationEn, 'zh-Hant': validationZhHant, ja: validationJa,
  ko: validationKo, fr: validationFr, de: validationDe, 'es-419': validationEs419,
  'pt-BR': validationPtBR, it: validationIt, ru: validationRu,
});
