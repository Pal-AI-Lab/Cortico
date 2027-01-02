/**
 * 调试帧与 /api/status 的前端读取形状。服务端 contribution 可提供可选字段，视图按字段是否存在决定展示；保留服务端键名，集中读取当前状态字段。
 */
import { labelOf, type Language } from '../../core/language.ts';

export interface ToolOwner {
  kind?: string;
  id?: string;
  label?: string;
}

/** `/api/tool-schemas` 与 debug hello 里的工具表条目。 */
export interface ToolSchemaDoc {
  name: string;
  description?: string;
  parameters?: unknown;
  owner?: ToolOwner | null;
  tags?: readonly string[];
}

/** `/api/sessions` 的一行(主意识与各 fork)。 */
export interface SessionStat {
  id: string;
  label: string;
  /** 各界面语言的名称,`sessionsOf` 已据此换好 `label`。 */
  labels?: Partial<Record<Language, string>>;
  role: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  cacheHitTokens: number;
  cacheHitRate: number | null;
  messageCount: number;
  startedAt?: string;
  /** null = 还在跑 */
  endedAt?: string | null;
}

export interface UsageSnapshot {
  promptTokens?: number;
  cacheHitTokens?: number;
}

/**
 * 上下文预算。两个来源合成一份:core 在 `loop.context` 报物理上限与上游数过的
 * 部分;Persona在顶层 `context` 报自己的阶段预算与软预警线。
 */
export interface ContextBudget {
  /** Persona 的阶段预算;圈的分母取它与 hardTokens 中较小的一个 */
  maxTokens?: number;
  softRatio?: number;
  /** 模型一次请求能收的输入上限;窗口未知时 null */
  hardTokens?: number | null;
  /** estTokens 里上游数过的部分;整份估算时 0 */
  countedTokens?: number;
}

/** core 主循环的运行阶段:`status.loop.phase` 与 `phase` 帧;字段含义见 core 的 RunPhase。 */
export interface RunPhase {
  state: 'idle' | 'delivering' | 'model' | 'tools' | 'backoff' | 'handoff';
  round?: number;
  running: readonly string[];
  retryAt?: string;
  enteredAt: string;
}

export interface LoopStatus {
  estTokens?: number | null;
  messageCount?: number | null;
  lastUsage?: UsageSnapshot | null;
  batchesHandled?: number | null;
  roundsLastBatch?: number | null;
  paused?: boolean;
  scheduleBlocked?: boolean;
  truncating?: boolean;
  /** 投递水位:最后一条已投递或已了结事件的游标。 */
  lastDeliveredCursor?: number | null;
  /** 水位之后该进上下文却还没投递的外部事件数。 */
  behind?: number | null;
  context?: ContextBudget | null;
  phase?: RunPhase | null;
}

/** Persona自报的一枚状态筹码。框架照文本渲染,不解释里面说的是什么。 */
export interface StatusChip {
  label: string;
  tone?: 'plain' | 'warn' | 'accent';
}

export interface StatusSnapshot {
  modelConnection?: { name: string; model: string | null; module: string; moduleTitle: string; baseUrl: string; ready: boolean } | null;
  displayName?: string;
  loop?: LoopStatus | null;
  /**
   * Persona自报的状态筹码(「梦中」这类)。框架不认识任何一个人格概念,只把
   * 文本按 tone 画出来——这是人格概念上状态条的**唯一**出口。
   */
  chips?: StatusChip[] | null;
  /** 事件库最新一条的游标。游标跨 run 递增,不是条数。 */
  latestEventCursor?: number | null;
  /** 部署目录里还挂着开场引导的标记。 */
  onboardingPending?: boolean;
  consoleOnline?: number | null;
  context?: ContextBudget | null;
  [key: string]: unknown;
}

export function loopOf(st: StatusSnapshot | null): LoopStatus {
  return st?.loop ?? {};
}

/** 上下文预算:`status.loop.context`(core)与 `status.context`(Persona)合成,后者的键覆盖前者。 */
export function contextOf(st: StatusSnapshot | null): ContextBudget {
  if (!st) return {};
  const inLoop = loopOf(st).context;
  const own = st.context;
  return {
    ...(inLoop && typeof inLoop === 'object' ? inLoop : {}),
    ...(own && typeof own === 'object' ? own : {}),
  };
}

/** 一个字符串字段,不是字符串就当没有。 */
export function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** 一个数组字段,不是数组就当空。 */
export function arr<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

/** 帧或回应里的会话清单,名称换成界面语言。 */
export function sessionsOf(v: unknown): SessionStat[] {
  return arr<SessionStat>(v).map((s) => ({ ...s, label: labelOf(s) ?? s.id }));
}

/** Persona自报的状态筹码;形状不对的条目丢掉,坏数据不该让状态条整条消失。 */
export function chipsOf(st: StatusSnapshot | null): StatusChip[] {
  return arr<unknown>(st?.chips).flatMap((c) => {
    if (!c || typeof c !== 'object') return [];
    const { tone, ...named } = c as { label?: string; labels?: Record<string, string>; tone?: unknown };
    const label = labelOf(named);
    if (typeof label !== 'string' || !label) return [];
    return [{ label, ...(tone === 'warn' || tone === 'accent' ? { tone } : {}) }];
  });
}
