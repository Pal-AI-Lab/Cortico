/**
 * 用量与成本页读取跨重启保留的调用流水，按时段与范围统计 token、成本和请求次数，按各角色实际模型计价。
 * 页头下方的时间范围作用于整页；其下分为总览、Token 活跃度、用量时间序列与分组明细四节。
 * 状态属于本次 mount，换算币种除外(存在 memo 里，换页与重启后沿用);定时器使用 lifecycle.interval，监听绑定 signal，tooltip 挂在本页 root。
 * 柱图由 chart.ts 提供，活跃度格子图由 activity.ts 提供。
 */

import { labelOf } from '../../core/language.ts';
import { GAP, joined } from '../../core/punctuation.ts';
import type { WebUi, WebUiSheet, Disposable } from '../../../shared/client-panel.ts';
import { get } from '../../core/api.ts';
import { readFeedback } from '../../ui/problem.ts';
import { createMemo } from '../../core/memo.ts';
import { esc } from '../../ui/dom.ts';
import { webUiFormat, currencyName, currencySymbol, formatMoney } from '../../ui/format.ts';
import { timeOfDay } from '../../ui/dates.ts';
import { getThemeStudio } from '../../theme/studio.ts';
import type { FeatureContext, FrameworkFeature } from '../feature.ts';
import { pageIntro } from '../../ui/page.ts';
import { ACTIVITY_CONTEXT_DAYS, renderActivity } from './activity.ts';
import { bucketSpan, renderChart } from './chart.ts';
import { U_TYPES, themeColorResolver } from './labels.ts';
import { bucketFits, MAX_BUCKETS, rangeDays, usageQuery } from './range.ts';
import { createUsageState } from './state.ts';
import { S } from './strings.ts';
import { createUsageTip } from './tooltip.ts';
import type { UsageAccum, UsageAggregate, UsageBucketOption, UsageDailyTokens, UsageDim, UsageGroupStat, UsageMetric, UsageRateSource } from './types.ts';
import { fadeIn, foldTo, resize } from '../../core/motion.ts';
import { dateRange } from '../../ui/date-range.ts';
import { fitRow } from '../../ui/fit-row.ts';

/** 自动刷新的周期。 */
const LIVE_MS = 15_000;
/** 图区变宽变窄后延迟重画图表，合并连续的尺寸变化。 */
const RESIZE_DEBOUNCE_MS = 80;

/** 换算币种，空串表示自动 */
const memo = createMemo('cortico.usage.');

const BUCKETS: ReadonlyArray<{ value: UsageBucketOption; label: string }> = [
  { value: 'auto', label: S.bucketAuto },
  { value: 'minute', label: S.bucketMinute },
  { value: 'hour', label: S.bucketHour },
  { value: 'day', label: S.bucketDay },
  { value: 'week', label: S.bucketWeek },
  { value: 'month', label: S.bucketMonth },
];

const PRESETS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '1', label: S.presetToday },
  { value: '3', label: S.preset3 },
  { value: '7', label: S.preset7 },
  { value: '30', label: S.preset30 },
  { value: '90', label: S.preset90 },
  { value: '0', label: S.presetCustom },
];

const METRICS: ReadonlyArray<{ value: UsageMetric; label: string }> = [
  { value: 'cost', label: S.metricCost },
  { value: 'tokens', label: 'Token' },
  { value: 'calls', label: S.cardCalls },
];

const SPLITS: ReadonlyArray<{ dim: UsageDim; label: string }> = [
  { dim: 'type', label: S.dimType },
  { dim: 'role', label: S.dimRole },
  { dim: 'world', label: S.dimWorld },
  { dim: 'model', label: S.dimModel },
];

/** 桶里没有 World 与调用用途的交叉，选了一个就取消另一个。 */
const EXCLUSIVE: Partial<Record<UsageDim, UsageDim>> = { world: 'role', role: 'world' };

/** 已知金额。全部未计价为「未知」;部分未计价时金额是下限,后缀标出。 */
function costText(amount: number, a: Partial<UsageAccum>, cur: string, decimals: 2 | 3 = 2): string {
  const unpriced = a.unpricedCalls || 0;
  if (unpriced > 0 && !(a.pricedCalls || 0) && !amount) return S.unknown;
  return formatMoney(amount, cur, decimals) + (unpriced > 0 ? S.partialMark : '');
}

/** 读数卡里的金额，「+未计价」用小一号的字。 */
function costValue(ui: WebUi, amount: number, a: Partial<UsageAccum>, cur: string, decimals: 2 | 3 = 2): HTMLElement {
  const text = costText(amount, a, cur, decimals);
  const mark = S.partialMark.trim();
  const el = ui.h('span');
  if (!text.endsWith(S.partialMark)) { el.textContent = text; return el; }
  el.append(text.slice(0, -S.partialMark.length), ui.h('span', 'stat-mark', mark));
  return el;
}

/** 节标题右侧放这一节的切换控件。 */
function headActions(ui: WebUi, sheet: WebUiSheet, ...actions: HTMLElement[]): HTMLElement {
  const title = sheet.el.querySelector('h3')!;
  const head = ui.h('div', 'usec-head');
  title.replaceWith(head);
  head.append(title, ...actions);
  return head;
}

/** 部署时区里的今天；还不知道时区时用本机的。 */
function dayIn(timeZone?: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/** 控件条里的一组：小标签加它管的控件。 */
function group(ui: WebUi, label: string, ...controls: HTMLElement[]): HTMLSpanElement {
  const el = ui.h('span', 'ugroup');
  el.append(ui.h('span', 'ulabel', label), ...controls);
  return el;
}

export function mountUsage(ctx: FeatureContext): void {
  const { ui, root, lifecycle } = ctx;
  const doc = root.ownerDocument;
  const state = createUsageState();
  const color = themeColorResolver(doc);
  const tip = lifecycle.own(createUsageTip(doc, root));

  // ---- 页头：刷新 -----------------------------------------------------------
  const liveBox = ui.checkbox(S.liveRefresh, {
    title: S.liveRefreshTitle(LIVE_MS / 1000),
    onChange: (on) => setLive(on),
  });
  const refreshBtn = ui.button(S.refresh, { size: 'sm', icon: 'refresh', onClick: () => void load() });
  const intro = pageIntro(ui, S.pageTitle, undefined, [liveBox.el, refreshBtn]);

  // ---- 时间范围：页头第二行，随页头吸顶 --------------------------------------
  // 日期读到后一直在：预设档显示它算出的范围，改日期即切到自定义档，切换时这一行不变形。
  const presets = ui.segmented(PRESETS, {
    size: 'sm',
    value: String(state.days),
    onSelect: (v) => {
      state.days = Number(v);
      if (state.days === 0) {
        state.from = range.from();
        state.to = range.to();
      }
      void load();
    },
  });
  presets.el.classList.add('uswitch');
  const range = dateRange(doc, ctx.signal, {
    labels: { from: S.rangeFrom, to: S.rangeTo },
    today: () => dayIn(state.data?.timezone ?? undefined),
    onChange: () => {
      state.days = 0;
      state.from = range.from();
      state.to = range.to();
      presets.setValue('0');
      void load();
    },
  });
  // 统计按部署时区分日，这里只显示，与日期框同样式。
  const timezone = ui.input({ type: 'text' });
  timezone.readOnly = true;
  timezone.tabIndex = -1;
  timezone.classList.add('utz');
  timezone.setAttribute('aria-label', S.timezone);
  const dates = ui.h('span', 'udates');
  dates.append(range.el, timezone);
  dates.hidden = true;
  /** 刷新失败与账目存储异常，在结果之外，不随过期的结果变淡；没有时不占位。 */
  const notice = ui.h('div', 'list-problem');
  notice.hidden = true;
  notice.setAttribute('role', 'status');
  notice.classList.add('unotice');
  const rangeBar = ui.h('div', 'urangebar');
  rangeBar.append(presets.el, dates);
  // 放不下时依次：藏时区、收窄按钮、日期去掉年份、藏日期（选了自定义时仍显示）
  fitRow(rangeBar, ctx.signal, { steps: 4, parts: '.seg, .date-range, .utz' });
  intro.append(rangeBar);

  // ---- 总览：读数、成本构成与计费口径 -----------------------------------------
  const overview = ui.sheet({ title: S.sectionOverview });
  let basis = 'marginal';
  let currency = memo.get('currency', '');
  // 数据回来前先按记住的币种显示，免得选择框闪一下「自动」。
  const currencySelect = ui.select({
    options: [{ value: '', label: S.autoCurrency }, ...(currency ? [{ value: currency, label: currencyName(currency) }] : [])],
    onChange: value => { currency = value; memo.set('currency', value); void load(); },
  });
  currencySelect.value = currency;
  const basisSelect = ui.select({ options: [{value:'marginal',label:S.basisMarginal},{value:'equivalent',label:S.basisEquivalent}], onChange: value => { basis = value; void load(); } });
  basisSelect.setAttribute('aria-label', S.ledger);
  // 换算币种的汇率与出处，只读。放在「计费口径」左边：控件靠右排，它出现、变长只往左长，不推动选择框。
  const rateText = ui.h('span', 'ulabel');
  const rateSource = ui.h('span', 'ulabel ursrc');
  const rateDate = ui.h('span', 'ulabel udate');
  const rateBox = ui.h('span', 'urate');
  rateBox.append(rateText, rateSource, rateDate);
  rateBox.hidden = true;
  const ledger = ui.h('span', 'uledger');
  ledger.append(rateBox, ui.h('span', 'ulabel', S.ledger), basisSelect, currencySelect);
  // 先试着留在标题那一行：藏汇率日期，再藏「计费口径」；还放不下才换行，换行后同样先藏日期
  fitRow(headActions(ui, overview, ledger), ctx.signal, { steps: 5, parts: 'h3, .urate > *, .uledger > .ulabel, .uledger > select' });
  const cards = ui.h('div', 'ukpis');
  const compBox = ui.h('div', 'ucomp');
  const billingNote = ui.h('p', 'muted ufoot');
  overview.body.append(cards, compBox, billingNote);

  // ---- Token 活跃度 ---------------------------------------------------------
  const activity = ui.sheet({ title: S.sectionActivity });
  const activityBox = ui.h('div');
  activity.body.appendChild(activityBox);
  /** 最近一次的按天数据与它对应的页面范围；改窗宽时用它重画。 */
  let activityData: { daily: readonly UsageDailyTokens[]; from: string; to: string } | null = null;

  // ---- 用量时间序列 ---------------------------------------------------------
  const trend = ui.sheet({ title: S.mainTitle });
  const metricSeg = ui.segmented(METRICS, {
    size: 'sm',
    value: state.metric,
    onSelect: (v) => { state.metric = v as UsageMetric; resize(trend.body, renderMain); },
  });
  metricSeg.el.classList.add('uswitch');
  headActions(ui, trend, metricSeg.el);
  const bucketSeg = ui.segmented(BUCKETS, {
    size: 'sm',
    value: state.bucket,
    onSelect: (v) => { state.bucket = v as UsageBucketOption; void load(); },
  });
  bucketSeg.el.classList.add('uswitch');
  /**
   * Greys the granularities that would draw more than MAX_BUCKETS bars over the range. A pick that no longer
   * fits moves to the finest one that does.
   */
  function fitBuckets(): void {
    const span = rangeDays(state.days, { from: state.from, to: state.to });
    BUCKETS.forEach(({ value }, i) => {
      const button = bucketSeg.el.children[i] as HTMLButtonElement;
      const fits = bucketFits(value, span);
      button.disabled = !fits;
      button.title = fits ? '' : S.bucketTooFine(MAX_BUCKETS);
    });
    if (bucketFits(state.bucket, span)) return;
    state.bucket = BUCKETS.find(({ value }) => value !== 'auto' && bucketFits(value, span))?.value ?? 'auto';
    bucketSeg.setValue(state.bucket);
  }
  // 拆分维度可多选：同一组按钮，按下的高亮。
  const splitWrap = ui.h('div', 'segwrap sm umulti');
  const splitBtns = SPLITS.map(({ dim, label }) => {
    const btn = ui.h('button', 'seg', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('click', () => {
      state.splitDims[dim] = !state.splitDims[dim];
      const other = EXCLUSIVE[dim];
      if (state.splitDims[dim] && other) state.splitDims[other] = false;
      for (const b of splitBtns) {
        b.btn.classList.toggle('active', !!state.splitDims[b.dim]);
        b.btn.setAttribute('aria-pressed', String(!!state.splitDims[b.dim]));
      }
      resize(trend.body, renderMain);
    }, { signal: ctx.signal });
    splitWrap.appendChild(btn);
    return { dim, btn };
  });
  const sortBox = ui.checkbox(S.sortByShare, {
    title: S.sortByShareTitle,
    onChange: (on) => { state.sortByShare = on; resize(trend.body, renderMain); },
  });
  const mainLegend = ui.h('div', 'chart-legend');
  const mainBox = ui.h('div', 'uchart');
  const chartCtrls = ui.h('div', 'uctrls');
  chartCtrls.append(group(ui, S.granularity, bucketSeg.el), group(ui, S.split, splitWrap, sortBox.el));
  trend.body.append(chartCtrls, mainLegend, mainBox);

  // ---- 分组明细：同一时刻显示一张 -------------------------------------------
  const breakdown = ui.sheet({ title: S.sectionBreakdown });
  const GROUP_HEAD = [S.headCalls, S.headInput, S.headOutput, S.headCache, S.headCost, S.headAvg];
  const groupTables = {
    role: ui.table({ head: [S.dimRole, ...GROUP_HEAD] }),
    model: ui.table({ head: [S.dimModel, ...GROUP_HEAD] }),
    instance: ui.table({ head: [S.dimInstance, ...GROUP_HEAD] }),
    world: ui.table({ head: [S.dimWorld, ...GROUP_HEAD] }),
  };
  type GroupKey = keyof typeof groupTables;
  const tableBox = ui.h('div');
  /**
   * 换成较短的表时，先按旧表高度撑住，免得页面贴底时被浏览器上拉；多出的空白滚出视口下方后再放开，
   * 那时收回它看不见。
   */
  const releaseHold = (): void => {
    const held = parseFloat(tableBox.style.minHeight);
    if (!held) return;
    const extra = held - (tableBox.firstElementChild as HTMLElement).offsetHeight;
    if (extra <= 0 || root.scrollTop + root.clientHeight <= root.scrollHeight - extra) tableBox.style.minHeight = '';
  };
  root.addEventListener('scroll', releaseHold, { passive: true, signal: ctx.signal });
  const showGroup = (key: GroupKey): void => {
    const before = tableBox.offsetHeight;
    tableBox.replaceChildren(groupTables[key].el);
    tableBox.style.minHeight = before ? `${before}px` : '';
    releaseHold();
  };
  const groupSeg = ui.segmented([
    { value: 'role', label: S.byRole },
    { value: 'model', label: S.byModel },
    { value: 'instance', label: S.byInstance },
    { value: 'world', label: S.byWorld },
  ], { size: 'sm', value: 'role', onSelect: (v) => resize(tableBox, () => showGroup(v as GroupKey)) });
  groupSeg.el.classList.add('uswitch');
  headActions(ui, breakdown, groupSeg.el);
  breakdown.body.appendChild(tableBox);
  showGroup('role');

  const results = ui.h('div', 'uresults');
  results.append(overview.el, activity.el, trend.el, breakdown.el);
  root.append(intro, notice, results);

  // ---- 渲染 -----------------------------------------------------------------

  function renderMain(): void {
    const calls = state.metric === 'calls';
    for (const { dim, btn } of splitBtns) if (dim === 'type' || dim === 'world') { btn.disabled = calls; btn.title = calls ? S.splitNotForCalls : ''; }
    if (!state.data) return;
    renderChart(
      { doc, ui, box: mainBox, legend: mainLegend, tip, color },
      { ...state.data, byWorld: labeledWorlds(state.data) },
      { metric: state.metric, dims: state.splitDims, sort: state.sortByShare },
    );
  }

  function renderCards(d: UsageAggregate): void {
    const cur = d.currency || 'USD';
    const t: Partial<UsageGroupStat> = d.totals || {};
    const series = d.series || [];
    const calls = t.calls || 0;
    // 空范围整排清零的读数读起来像坏了;一句话说清"没数据"和"数据坏了"的分别。
    if (calls === 0) {
      cards.replaceChildren(ui.placeholder(S.noCalls));
      return;
    }
    // 均价与平均 token 同取成功调用。
    const successful = d.successful ?? t;
    const okCalls = successful.calls || 0;
    const avgCost = okCalls ? (successful.cost || 0) / okCalls : 0;
    const avgTok = okCalls ? ((successful.promptTokens || 0) + (successful.completionTokens || 0)) / okCalls : 0;
    const rShare = (t.completionTokens || 0) > 0
      ? (t.reasoningTokens || 0) / (t.completionTokens || 1)
      : null;
    let peak: (typeof series)[number] | null = null;
    for (const p of series) if ((p.cost || 0) > 0 && (!peak || (p.cost || 0) > (peak.cost || 0))) peak = p;
    // 失败消耗是总消耗的子集。
    const f: Partial<UsageAccum> = d.failed || {};
    const failed = f.calls || 0;
    const unpriced = t.unpricedCalls || 0;

    const items: (Parameters<typeof ui.stat>[0] & { full?: string })[] = [
      {
        k: S.cardKnownCost, v: costValue(ui, t.cost || 0, t, cur), full: costText(t.cost || 0, t, cur), accent: true,
        unit: unpriced > 0 ? S.unpriced(webUiFormat.count(unpriced)) : `${S.cardCoverage} ${webUiFormat.count(t.pricedCalls || 0)} / ${webUiFormat.count(calls)}`,
      },
      {
        k: S.cardCalls, v: webUiFormat.count(calls),
        unit: failed > 0
          ? joined(`${S.cardFailed} ${S.failedCalls(webUiFormat.count(failed))}`, S.burned(webUiFormat.count((f.promptTokens || 0) + (f.completionTokens || 0))))
          : '',
      },
      { k: S.cardInput, v: webUiFormat.count(t.promptTokens || 0), unit: S.hitRate(webUiFormat.percent(t.cacheHitRate)) },
      { k: S.cardOutput, v: webUiFormat.count(t.completionTokens || 0), unit: S.reasoningShare(webUiFormat.percent(rShare)) },
      { k: S.cardAvgCost, v: okCalls ? costValue(ui, avgCost, successful, cur, 3) : '—', full: okCalls ? costText(avgCost, successful, cur, 3) : '', unit: okCalls ? S.approxTok(webUiFormat.count(Math.round(avgTok))) : '' },
      { k: S.cardPeak, v: peak ? costValue(ui, peak.cost || 0, peak, cur) : '—', full: peak ? costText(peak.cost || 0, peak, cur) : '', unit: peak ? bucketSpan(peak.bucket, d.bucket || 'day') : '' },
    ];
    cards.replaceChildren(...items.map((item) => {
      const el = ui.stat(item);
      // 金额后的「+未计价」和副行放不下时截断，悬停可看全文。
      const full = [item.full, item.unit].filter(Boolean).join('\n');
      if (full) el.title = full;
      return el;
    }));
  }

  /** 一条横条加图例；没有已知成本时整行收起，原因写在图下。 */
  function renderComposition(d: UsageAggregate): void {
    const cur = d.currency || 'USD';
    const t: Partial<UsageGroupStat> = d.totals || {};
    const total = t.cost || 0;
    compBox.hidden = !(total > 0);
    if (compBox.hidden) return;
    const parts = [
      { label: S.partCacheHit, val: t.costCacheHit || 0, color: color(U_TYPES[0]!.color) },
      { label: S.partCacheMiss, val: t.costCacheMiss || 0, color: color(U_TYPES[1]!.color) },
      { label: S.partOutput, val: t.costOutput || 0, color: color(U_TYPES[2]!.color) },
    ];
    if (t.costOther) parts.push({ label: S.partOther, val: t.costOther, color: color('chart-4') });
    const bar = ui.h('div', 'sharebar compbar');
    const leg = ui.h('div', 'compleg');
    // 横条的一段与它的图例互相联动：悬停任一个，两者一起高亮，其余淡出。
    const focus = (seg: HTMLElement | null, it: HTMLElement | null): void => {
      compBox.classList.toggle('is-focus', !!seg);
      for (const el of compBox.querySelectorAll('.is-hi')) el.classList.remove('is-hi');
      seg?.classList.add('is-hi');
      it?.classList.add('is-hi');
    };
    for (const p of parts) {
      const seg = ui.h('div', 'compseg');
      seg.style.width = (p.val / total) * 100 + '%';
      seg.style.background = p.color;
      const it = ui.h('span', 'compitem');
      const tipHtml = `<div class="tt-h">${esc(p.label)}</div><div class="tt-tot">${webUiFormat.money(p.val, cur)}${GAP}${webUiFormat.percent(p.val / total)}</div>`;
      seg.addEventListener('mouseenter', () => { focus(seg, it); tip.show(tipHtml, p.label); }, { signal: ctx.signal });
      seg.addEventListener('mousemove', (ev) => tip.move(ev), { signal: ctx.signal });
      seg.addEventListener('mouseleave', () => { focus(null, null); tip.hide(); }, { signal: ctx.signal });
      it.addEventListener('mouseenter', () => focus(seg, it), { signal: ctx.signal });
      it.addEventListener('mouseleave', () => focus(null, null), { signal: ctx.signal });
      bar.appendChild(seg);
      const sw = ui.h('span', 'compsw');
      sw.style.background = p.color;
      it.append(
        sw,
        ui.h('span', null, p.label),
        ui.h('span', 'compamt', webUiFormat.money(p.val, cur)),
        ui.h('span', 'comppct', webUiFormat.percent(p.val / total)),
      );
      leg.appendChild(it);
    }
    compBox.replaceChildren(ui.h('span', 'ulabel', S.compTitle), bar, leg);
  }

  /**
   * 首列印的是**声明方给的名字**，后面跟 id 原文；给不出名字就只印 id。角色 id 由Persona定义、
   * 模型名由供应商定义，控制台两边都不认识，也就不为任何一边备一张翻译表。
   */
  function renderGroup(
    table: ReturnType<WebUi['table']>,
    groups: readonly UsageGroupStat[],
    cur: string,
  ): void {
    table.clear(groups.length ? undefined : S.noData);
    if (!groups.length) return;
    for (const g of groups) {
      const avg = g.calls ? (g.cost || 0) / g.calls : 0;
      const name = ui.h('span', null, g.label || g.key);
      if (g.label && g.label !== g.key) name.appendChild(ui.h('span', 'data-extra', ` ${g.key}`));
      table.addRow([
        name,
        { text: webUiFormat.count(g.calls || 0), cls: 'mono' },
        { text: webUiFormat.count(g.promptTokens), cls: 'mono' },
        { text: webUiFormat.count(g.completionTokens), cls: 'mono' },
        { text: webUiFormat.percent(g.cacheHitRate), cls: 'mono' },
        { text: costText(g.cost || 0, g, cur), cls: 'mono' },
        { text: costText(avg, g, cur, 3), cls: 'mono' },
      ]);
    }
  }

  /** 日期显示服务端算出的范围；没有限定的一头分别是最早和今天。 */
  function renderRange(d: UsageAggregate): void {
    range.setValue(d.from ?? '', d.to || dayIn(d.timezone ?? undefined));
    timezone.value = d.timezone ?? '';
    timezone.hidden = !timezone.value;
    if (dates.hidden) { dates.hidden = false; fadeIn([dates]); }
  }

  function renderRateSource(source: UsageRateSource | undefined): void {
    rateSource.textContent = '';
    rateDate.textContent = source?.kind === 'live' ? source.date : '';
    if (source?.kind === 'builtin') rateSource.textContent = S.rateBuiltin(source.date);
    else if (source?.kind === 'live') {
      const link = ui.h('a', '', source.feed);
      link.href = source.site;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      rateSource.append(link);
    }
  }

  function renderNotes(): void {
    const d = state.data;
    const ledgerError = d?.ledger?.error ? S.ledgerError(d.ledger.pending, d.ledger.error).trim() : '';
    if (ledgerError) notice.textContent = ledgerError;
    foldTo(notice, !!ledgerError);
  }

  function renderAll(d: UsageAggregate, daily: readonly UsageDailyTokens[] | null): void {
    const currencies = d.currencies ?? [];
    // 记住的币种可能已不在可选集（账目里无此币种）：清掉偏好退回自动，否则选择框
    // 空着而金额仍按无法换算的币种算。
    if (currency && currencies.length && !currencies.includes(currency)) {
      currency = '';
      memo.set('currency', '');
      void load();
    }
    currencySelect.replaceChildren(...['', ...currencies].map(value => {
      const option = doc.createElement('option');
      option.value = value;
      option.textContent = value ? currencyName(value) : S.autoCurrency;
      return option;
    }));
    currencySelect.value = currency;
    const shown = d.currency || 'USD';
    const rate = shown === 'USD' ? undefined : d.rates?.[shown];
    // 先写字再展开，展开才量得到最后的宽度；收起时留着旧字，收完再说。
    if (rate !== undefined) {
      rateText.textContent = `${currencySymbol('USD')}1 = ${currencySymbol(shown)}${Number(rate.toPrecision(5))}`;
      renderRateSource(d.rateSources?.[shown]);
    }
    foldTo(rateBox, rate !== undefined, { axis: 'x' });
    billingNote.textContent = S.billingHint +
      (d.totals?.unknownUsageCalls ? S.unknownUsage(webUiFormat.count(d.totals.unknownUsageCalls)) : '');
    renderRange(d);
    renderNotes();
    resize(overview.body, () => { renderCards(d); renderComposition(d); });
    if (daily && d.from && d.to) {
      const prev = activityData;
      activityData = { daily, from: d.from, to: d.to };
      const moved = prev && (prev.from !== d.from || prev.to !== d.to);
      renderActivity({ ui, box: activityBox, tip }, daily, activityData, !prev ? 'enter' : moved ? prev : null);
    }
    const cur = d.currency || 'USD';
    renderGroup(groupTables.role, d.byRole || [], cur);
    renderGroup(groupTables.model, d.byModel || [], cur);
    renderGroup(groupTables.instance, d.byInstance || [], cur);
    renderWorlds(d);
    resize(trend.body, renderMain);
  }

  /** World id 到 /api/worlds 给的显示名;不在清单里的(已删除的 World)首列只印 id。 */
  let worldLabels = new Map<string, string>();
  function labeledWorlds(d: UsageAggregate): UsageGroupStat[] {
    return (d.byWorld || []).map((g) => ({ ...g, label: worldLabels.get(g.key) }));
  }
  /** 按 World 一表，末行是未归属。 */
  function renderWorlds(d: UsageAggregate): void {
    const worlds = labeledWorlds(d);
    const unattributed = d.unattributed?.calls ? [{ ...d.unattributed, key: S.unattributed }] : [];
    renderGroup(groupTables.world, [...worlds, ...unattributed], d.currency || 'USD');
  }

  // ---- 取数 -----------------------------------------------------------------

  /** 每次取数自增;只有最新一次的结果或失败能落到页面上。 */
  let generation = 0;
  let loadedAt = '';
  const reading = readFeedback(doc, {
    signal: ctx.signal, body: cards, retry: () => load(),
    // the results of the last reading stay, dimmed, with when and for which days they were read
    words: (why) => (state.data ? `${S.stale(why, loadedAt)} ${state.data.from ?? ''} – ${state.data.to ?? ''}` : S.loadFailed(why)),
  });
  results.before(reading.el);

  /** 主数据按所选粒度分桶；dailyTokenDays 提供活跃度图的每日用量。 */
  async function load(): Promise<void> {
    const mine = ++generation;
    fitBuckets();
    const extra = `&basis=${basis}&currency=${encodeURIComponent(currency)}&dailyTokenDays=${ACTIVITY_CONTEXT_DAYS}`;
    try {
      const d = await get<UsageAggregate>(
        `/api/usage?${usageQuery(state.bucket, state.days, { from: state.from, to: state.to })}${extra}`,
        { signal: ctx.signal },
      );
      if (ctx.signal.aborted || mine !== generation) return;
      state.data = { ...d, byRole: (d.byRole ?? []).map((group) => ({ ...group, label: labelOf(group) })) };
      loadedAt = timeOfDay(Date.now());
      results.classList.remove('u-stale');
      reading.ok();
      renderAll(d, d.dailyTokens ?? null);
    } catch (err) {
      if (mine === generation && reading.failed(err) && state.data) results.classList.add('u-stale');
    }
  }

  // ---- 自动刷新 -------------------------------------------------------------

  let liveTimer: Disposable | null = null;
  function setLive(on: boolean): void {
    liveTimer?.dispose();
    liveTimer = on ? lifecycle.interval(() => void load(), LIVE_MS) : null;
  }

  // ---- 重画触发：主题换色 / 页面宽度变化 -------------------------------------
  // 两者都只重画，不重取：数据没变，变的是画布与配色。

  /** 配色变了。图上的颜色是从 CSS 变量现读的，所以只能整张重画。 */
  function repaint(): void {
    tip.hide();
    if (!state.data) return;
    renderMain();
    renderComposition(state.data);
  }

  lifecycle.own(getThemeStudio({ doc }).onChange(() => repaint()));

  const view = doc.defaultView;
  if (view) {
    let pending: Disposable | null = null;
    let width = 0;
    const observer = new view.ResizeObserver(() => {
      if (!state.data || mainBox.clientWidth === width) return;
      width = mainBox.clientWidth;
      pending?.dispose();
      pending = lifecycle.timeout(() => {
        renderMain();
        if (activityData) renderActivity({ ui, box: activityBox, tip }, activityData.daily, activityData, null);
      }, RESIZE_DEBOUNCE_MS);
    });
    observer.observe(mainBox);
    ctx.signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  }

  renderNotes();
  compBox.hidden = true;
  cards.appendChild(ui.placeholder(S.loading));
  void load();
  // 读不到清单时 World 一表照样按 id 列出。
  void get<{ worlds?: Array<{ id: string; label?: string }> }>('/api/worlds', { signal: ctx.signal }).then((data) => {
    worldLabels = new Map((data.worlds ?? []).flatMap((world) => (world.label ? [[world.id, world.label] as const] : [])));
    if (!state.data) return;
    renderWorlds(state.data);
    if (state.splitDims.world) renderMain();
  }, () => {});
}

export const usageFeature: FrameworkFeature = {
  route: 'usage',
  label: S.navLabel,
  icon: 'chart',
  navGroup: S.navGroup,
  needsAny: ['usage'],
  mount: mountUsage,
};
