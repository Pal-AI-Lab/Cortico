import { pick, type Language } from '../../core/language.ts';
import { text as zhHant, panel as panelZhHant } from './strings.zh-Hant.ts';
import { text as ja, panel as panelJa } from './strings.ja.ts';
import { text as ko, panel as panelKo } from './strings.ko.ts';
import { text as fr, panel as panelFr } from './strings.fr.ts';
import { text as de, panel as panelDe } from './strings.de.ts';
import { text as es419, panel as panelEs419 } from './strings.es-419.ts';
import { text as ptBR, panel as panelPtBR } from './strings.pt-BR.ts';
import { text as it, panel as panelIt } from './strings.it.ts';
import { text as ru, panel as panelRu } from './strings.ru.ts';

/** Server side: module description, ConfigGroup titles, layout and panel titles, and validation errors. */
const zh = {
  description: '连接兼容 Responses API 的模型服务。',
  extraHeaders: '附加请求头（JSON object）',
  extraBody: '附加请求体（JSON object）',
  endpointPath: 'Responses 端点路径',
  endpointPathDescription: '接在 API 地址后面，默认 /responses。',
  endpointPathSlash: '端点路径必须以 / 开头',
  extraHeadersObject: '附加请求头必须是字符串到字符串的对象',
  extraBodyObject: '附加请求体字段必须是对象',
  reasoningReplay: '思维链回传方式',
  reasoningReplayDescription: '「加密」把之前的思维链以签名过的密文发回给服务，「明文」发回文字。不确定服务接受哪种，点「测一下」。',
  reasoningReplayValue: '思维链回传方式只能是 encrypted 或 plaintext',
  syntheticReasoningText: '补填的内容',
  syntheticReasoningTextDescription: (fallback: string) => `模型会读到这段文字。留空用默认的「${fallback}」。`,
  syntheticReasoningTextValue: '补填的内容不能只有空白：端点会拒收整条请求',
  sendSyntheticReasoning: '补填思维链',
  sendSyntheticReasoningDescription: '有些工具调用不是模型自己发起的，前面没有思维链。开启时补上一段；有的服务缺了这一段会拒绝请求（400）。',
  reasoningPanel: '思维链',
  layout: { connection: '连接', model: '模型', pricing: '成本与计价', advanced: '高级设置', generation: '生成参数', requests: '请求', key: '密钥' },
  bodyRequired: '需要请求体',
  instanceNameRequired: '需要端点名',
  unknownPanel: '未知面板',
  unknownMethod: '未知操作',
  modelRequired: '先选模型',
  thinkingOff: '现在没有开启推理，不会回传思维链，不用测',
  title: "OpenAI Responses 兼容",
};
export const en: typeof zh = {
  description: 'Connect to Responses-compatible model services.',
  extraHeaders: 'Extra headers (JSON object)',
  extraBody: 'Extra request body (JSON object)',
  endpointPath: 'Responses endpoint path',
  endpointPathDescription: 'Added after the API address; default /responses.',
  endpointPathSlash: 'The endpoint path must start with /',
  extraHeadersObject: 'Extra headers must be an object of strings',
  extraBodyObject: 'Extra body fields must be an object',
  reasoningReplay: 'Reasoning replay',
  reasoningReplayDescription: 'How earlier reasoning is sent back to the service: Encrypted sends the signed, encrypted content; Plaintext sends the text. Not sure which one the service accepts? Use Test.',
  reasoningReplayValue: 'Reasoning replay must be encrypted or plaintext',
  syntheticReasoningText: 'Filled-in text',
  syntheticReasoningTextDescription: (fallback: string) => `The model reads this text. Empty uses the default "${fallback}".`,
  syntheticReasoningTextValue: 'Synthetic reasoning text cannot be empty or blank: the endpoint rejects the whole request',
  sendSyntheticReasoning: 'Fill in missing reasoning',
  sendSyntheticReasoningDescription: 'Some tool calls are not made by the model and have no reasoning before them. When on, a short text is added there; some services reject the request without it (400).',
  reasoningPanel: 'Reasoning',
  layout: { connection: 'Connection', model: 'Model', pricing: 'Pricing', advanced: 'Advanced settings', generation: 'Generation', requests: 'Requests', key: 'Key' },
  bodyRequired: 'Request body required',
  instanceNameRequired: 'Endpoint name required',
  unknownPanel: 'Unknown panel',
  unknownMethod: 'Unknown method',
  modelRequired: 'Choose a model first',
  thinkingOff: 'Reasoning is off, so none is sent back and there is nothing to test',
  title: "OpenAI Responses Compatible",
};
export type Text = typeof zh;
export const text = (language: Language) => pick(language, {
  zh, en, 'zh-Hant': zhHant, ja, ko, fr, de, 'es-419': es419, 'pt-BR': ptBR, it, ru,
});

/** Client side: the reasoning group of the endpoint page. */
const panelZh = {
  encrypted: '加密',
  plaintext: '明文',
  detect: '测一下',
  on: '开启',
  off: '关闭',
  accepted: '通过',
  rejected: (status: number | null, error: string) => `被拒${status ? ` ${status}` : ''}：${error}`,
  skipped: '未测',
  applied: (label: string) => `已设为「${label}」，保存后生效`,
  undetermined: (bare: string, withReasoning: string) => `判断不出，设置没有改。不带思维链：${bare}；带明文思维链：${withReasoning}`,
};
export const panelEn: typeof panelZh = {
  encrypted: 'Encrypted',
  plaintext: 'Plaintext',
  detect: 'Test',
  on: 'On',
  off: 'Off',
  accepted: 'accepted',
  rejected: (status: number | null, error: string) => `rejected${status ? ` ${status}` : ''}: ${error}`,
  skipped: 'not tested',
  applied: (label: string) => `Set to ${label}; takes effect once saved`,
  undetermined: (bare: string, withReasoning: string) => `Could not tell; the setting is unchanged. Without reasoning: ${bare}; with plaintext reasoning: ${withReasoning}`,
};
export const panel = {
  zh: panelZh, en: panelEn, 'zh-Hant': panelZhHant, ja: panelJa, ko: panelKo, fr: panelFr,
  de: panelDe, 'es-419': panelEs419, 'pt-BR': panelPtBR, it: panelIt, ru: panelRu,
};
