/**
 * Persona发布的层 2 建议配置；层 3 的 `config.json` 部署值优先。
 * 内容是Persona参数与 session 阶段容量。用哪个模型、模型物理上下文上限
 * 都是 Provider 事实,不在这里。
 */
import type { ConfigGroup } from 'cortico/core/config-schema.ts';
import type { Language } from 'cortico/core/language.ts';
import { contextStageConfigGroup } from '../../cormini/persona/config.ts';
import { soulmateText } from './strings.ts';

/** Persona建议的配置片段(会被 config.json 覆盖) */
export interface PersonaConfig {
  context: {
    /** 用于计算预警阈值和交接笔记预算。 */
    maxTokens: number;
    /** 交接笔记预算占阶段预算的比例。 */
    keepRatio: number;
    /** 超过阶段预算的此比例时先提示；下一批结束时仍超出则交接。 */
    softRatio: number;
    /** 是否把部署 prompts/ 里的首轮对话作为合成开头送进请求。 */
    firstTurn: boolean;
  };
  loop: { softCap: number; hardCap: number };
  memo: { residentCap: number; activeCap: number };
  tick: {
    dayIntervalMinutes: [number, number];
    nightIntervalMinutes: number | null;
    nightStartHour: number;
    nightEndHour: number;
  };
  dream: { maxRounds: number };
}

/**
 * 这份Persona声明的可调项。WebUI 只按 JSON Schema 渲染,不解释
 * "memo 三级缓存""梦"等人格概念。
 *
 * 模型不归Persona:用哪个模型、怎么想整组归 Provider,它拿不到也不问。
 */
export function personaConfigGroup(language: Language): ConfigGroup {
  const t = soulmateText(language);
  const stage = contextStageConfigGroup('corti-soulmate', language).schema.properties;
  return {
  // id 是配置组的实例身份;同一进程中的多个 bot 必须可区分。
  id: 'corti-soulmate',
  // owner 是**角色**,词表由框架定(core / persona / module:*)。它回答的是
  // "这组参数归四分法里的哪一块",不包含具体实现名称。
  owner: 'persona',
  schema: {
    type: 'object',
    title: t.configTitle,
    description: t.configDesc,
    properties: {
      ...stage,
      'loop.softCap': {
        type: 'integer',
        title: t.softCap,
        minimum: 1,
        maximum: 100,
        multipleOf: 1,
        'x-suffix': t.suffixRequests,
        'x-hot': true,
        description: t.softCapDesc,
      },
      'loop.hardCap': {
        type: 'integer',
        title: t.hardCap,
        minimum: 1,
        maximum: 200,
        multipleOf: 1,
        'x-suffix': t.suffixRequests,
        'x-hot': true,
        description: t.hardCapDesc,
      },
      'memo.residentCap': {
        type: 'integer',
        title: t.residentCap,
        minimum: 1,
        maximum: 50,
        multipleOf: 1,
        'x-suffix': t.suffixItems,
        'x-hot': true,
        description: t.residentCapDesc,
      },
      'memo.activeCap': {
        type: 'integer',
        title: t.activeCap,
        minimum: 1,
        maximum: 200,
        multipleOf: 1,
        'x-suffix': t.suffixItems,
        'x-hot': true,
        description: t.activeCapDesc,
      },
      'tick.dayIntervalMinutes': {
        type: 'array',
        title: t.dayInterval,
        items: { type: 'integer', minimum: 1, maximum: 1440 },
        minItems: 2,
        maxItems: 2,
        'x-suffix': 'min',
        'x-hot': true,
        description: t.dayIntervalDesc,
      },
      'tick.nightIntervalMinutes': {
        type: 'integer',
        title: t.nightInterval,
        minimum: 0,
        maximum: 1440,
        multipleOf: 1,
        nullable: true,
        'x-suffix': 'min',
        'x-hot': true,
        description: t.nightIntervalDesc,
      },
      'tick.nightStartHour': {
        type: 'integer',
        title: t.nightStart,
        minimum: 0,
        maximum: 23,
        multipleOf: 1,
        'x-suffix': t.suffixHour,
        'x-hot': true,
        description: t.nightStartDesc,
      },
      'tick.nightEndHour': {
        type: 'integer',
        title: t.nightEnd,
        minimum: 0,
        maximum: 23,
        multipleOf: 1,
        'x-suffix': t.suffixHour,
        'x-hot': true,
        description: t.nightEndDesc,
      },
      'dream.maxRounds': {
        type: 'integer',
        title: t.dreamRounds,
        minimum: 1,
        maximum: 200,
        multipleOf: 1,
        'x-suffix': t.suffixRounds,
        'x-hot': true,
        description: t.dreamRoundsDesc,
      },
    },
  },
};
}

/** 取 id 与取值范围用;页面上的文案按请求语言生成。 */
export const PERSONA_CONFIG_GROUP: ConfigGroup = personaConfigGroup('zh');

export const PERSONA_DEFAULTS: PersonaConfig = {
  context: { maxTokens: 128000, keepRatio: 0.3333, softRatio: 0.85, firstTurn: false },
  loop: { softCap: 8, hardCap: 16 },
  // MEMORY 2 的三层容量(7±2 的 7)
  memo: { residentCap: 7, activeCap: 21 },
  // 作息:白天随机间隔 tick,深夜放缓
  tick: { dayIntervalMinutes: [30, 60], nightIntervalMinutes: 120, nightStartHour: 0, nightEndHour: 8 },
  dream: { maxRounds: 40 },
};
