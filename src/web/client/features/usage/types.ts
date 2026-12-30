/**
 * /api/usage 的线上 JSON 形状。usage 未挂载时允许空 series、null totals 和缺失字段，因此与服务端聚合器内部必填类型分开定义；数值由 uMetricVal/uTypeVal 集中归一。
 */

import type { Language } from '../../../../core/language.ts';

/** 一个累计单元：总量 + 成本三档拆分。桶点、子拆分、分组合计共用此形。 */
export interface UsageAccum {
  calls?: number;
  promptTokens?: number;
  completionTokens?: number;
  cacheHitTokens?: number;
  cacheMissTokens?: number;
  reasoningTokens?: number;
  cost?: number;
  costCacheHit?: number;
  costCacheMiss?: number;
  costOutput?: number;
  costOther?: number;
  unclassifiedInputTokens?: number;
  pricedCalls?: number;
  unpricedCalls?: number;
  unknownUsageCalls?: number;
}

/** 时间序列上的一个桶。三张子拆分表是"任意维度交叉堆叠"的寻址面。 */
export interface UsagePoint extends UsageAccum {
  /** 本地时区前缀，如 `2026-07-19T14:30` / `2026-07-19` / `2026-07` */
  bucket: string;
  byRole?: Record<string, UsageAccum>;
  byModel?: Record<string, UsageAccum>;
  /** `byRoleModel[role][model]`：角色×模型的交叉格 */
  byRoleModel?: Record<string, Record<string, UsageAccum>>;
  /** 本桶按 World 分到的份额，键是 World id。 */
  byWorld?: Record<string, UsageAccum>;
  /** 本桶不归任何 World 的部分；没有时省略。 */
  unattributed?: UsageAccum;
  /** `byWorldModel[world][model]`：World×模型的交叉格 */
  byWorldModel?: Record<string, Record<string, UsageAccum>>;
  /** 未归属部分按模型拆开；没有未归属时省略。 */
  unattributedByModel?: Record<string, UsageAccum>;
}

/**
 * 按 role / model 分组的合计。
 *
 * `key` 是不透明 id（角色 id 由Persona定义，模型名由供应商定义），
 * `label` 是**声明方随数据给的人话名**。控制台不为任何一个 id 备一张中文名表——
 * 备了就等于把某个具体 bot 的角色集写进了框架。给不出 label 时原样显示 `key`。
 */
export interface UsageGroupStat extends UsageAccum {
  key: string;
  /** 声明方给的显示名；缺省时用 `key`。 */
  label?: string;
  /** 各界面语言的显示名，优先于 `label`。 */
  labels?: Partial<Record<Language, string>>;
  cacheHitRate?: number | null;
}

/** 已解析的具体粒度。 */
export type UsageBucketUnit = 'minute' | 'hour' | 'day' | 'week' | 'month';
/** 请求粒度：具体粒度或 `auto`（按跨度自适应）。 */
export type UsageBucketOption = UsageBucketUnit | 'auto';

export type UsageRateSource =
  | { kind: 'live'; feed: string; site: string; date: string }
  | { kind: 'builtin'; date: string };

export interface UsageAggregate {
  ledger?: { pending: number; error: string | null };
  currency?: string;
  /** 这个计价基础下能显示的币种：有原价的，加上能换算到的。 */
  currencies?: string[];
  /** 1 USD 合多少该币种。 */
  rates?: Record<string, number>;
  /** 各币种汇率的出处：实时接口或内置值。 */
  rateSources?: Record<string, UsageRateSource>;
  basis?: 'marginal' | 'equivalent';
  balances?: Array<{ currency: string; basis: 'marginal' | 'equivalent'; knownAmount: number; pricedCalls: number; partialCalls: number }>;
  successful?: UsageAccum;
  bucket?: UsageBucketUnit;
  from?: string | null;
  to?: string | null;
  /** from/to 与桶键所在的部署时区。 */
  timezone?: string | null;
  /** 首末桶之间连续,没有调用的桶也在。 */
  series?: UsagePoint[];
  /** 逐日的输入加输出 token 合计；请求带 `dailyTokenDays` 时才有，窗口内没有记录时为空。 */
  dailyTokens?: UsageDailyTokens[];
  /** `usage` 未挂载时为 null。 */
  totals?: UsageGroupStat | null;
  byRole?: UsageGroupStat[];
  byModel?: UsageGroupStat[];
  /** 按发起调用的模型连接(Provider 实例)分组;同一模型走不同连接时分开。 */
  byInstance?: UsageGroupStat[];
  /** 按 World 分组，key 是 World id;一次请求的 token 与费用按来源分给各 World,calls 是分到份额的请求数。 */
  byWorld?: UsageGroupStat[];
  /** 不归任何 World 的部分。 */
  unattributed?: UsageGroupStat;
  /** 失败、丢弃和中断均计入 totals；此字段用于核对失败消耗。 */
  failed?: UsageAccum;
}

/** 一天的 token 合计，`day` 是部署时区的 `YYYY-MM-DD`。 */
export interface UsageDailyTokens {
  day: string;
  tokens: number;
}

/** 图上纵轴画的是什么。 */
export type UsageMetric = 'cost' | 'tokens' | 'calls';

/** 可拆分的维度。嵌套序恒为 类型 > 角色 > World > 模型；World 不与角色同选。 */
export type UsageDim = 'type' | 'role' | 'world' | 'model';

/** 成本/token 的三档分量。与 `U_TYPES` 的 key 对应。 */
export type UsageTypeKey = 'cacheHit' | 'cacheMiss' | 'output' | 'other';

/** 一段组合里的一格：某个维度取了某个键。 */
export interface UsageCompPart {
  dim: UsageDim;
  key: string;
  /** 「其他」一格合并的各键；有它时 `key` 是 `FOLD_KEY`。 */
  keys?: readonly string[];
}

/**
 * 一个堆叠段的身份 = 各维度取值的笛卡尔积中的一项。
 * 空数组表示"不拆分"（整根柱子就是合计）。
 */
export type UsageComposite = UsageCompPart[];

/** 拆分维度的勾选状态。 */
export type UsageDimFlags = Partial<Record<UsageDim, boolean>>;

/** 颜色解析器：把主题 token（`chart-1` / `chart-hit`）解析成一个具体颜色。 */
export type ColorResolver = (token: string) => string;
