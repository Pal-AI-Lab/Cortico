// @vitest-environment jsdom
const { calendarDay, timeOfDay } = (await import('../../src/web/client/ui/dates.ts')) as Any;
const { S: COMMON } = (await import('../../src/web/client/ui/strings.ts')) as Any;
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const { mountUsage } = (await import('../../src/web/client/features/usage/index.ts')) as Any;
const { S } = (await import('../../src/web/client/features/usage/strings.ts')) as Any;
const { createWebUi } = (await import('../../src/web/client/ui/index.ts')) as Any;
const { Lifecycle } = (await import('../../src/web/client/core/lifecycle.ts')) as Any;
const { bucketFits, MAX_BUCKETS } = (await import('../../src/web/client/features/usage/range.ts')) as Any;

type Any = any;

/** A range with no calls in it. */
const aggregate = { from: '2026-11-01', to: '2026-11-02', timezone: 'UTC', bucket: 'day', currency: 'USD', currencies: [], totals: { calls: 0 }, series: [], byRole: [], byModel: [], byInstance: [] };
const OFFLINE = 'usage store offline';
let life: Any, available: boolean, requested: Any[], usage: Any, worlds: Any[];

beforeEach(() => {
  available = true;
  usage = aggregate;
  worlds = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  requested = [];
  vi.stubGlobal('fetch', async (path: Any) => {
    if (String(path) === '/api/worlds') return new Response(JSON.stringify({ worlds }), { status: 200 });
    if (!String(path).startsWith('/api/usage?')) throw new Error(`Unexpected request: ${path}`);
    requested.push(new URLSearchParams(String(path).slice('/api/usage?'.length)));
    return available
      ? new Response(JSON.stringify(usage), { status: 200 })
      : new Response(JSON.stringify({ error: OFFLINE }), { status: 503 });
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-02T08:00:00Z'));
});

afterEach(() => {
  life?.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function mount(): Any {
  life = new Lifecycle((err: Any) => { throw err; });
  const root = document.createElement('div');
  document.body.append(root);
  const ui = createWebUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_: Any, fallback: Any) => fallback, set() {} } });
  mountUsage({ root, ui, signal: life.signal, lifecycle: life, capabilities: {}, router: { navigate() {}, addLeaveGuard: () => ({ dispose() {} }) }, onError(err: Any) { throw err; } });
  return { root, ui };
}

it('keeps refresh failures and their range beside stale results until retry succeeds, without duplicate notifications', async () => {
  const { root } = mount();
  await vi.waitFor(() => expect(root.textContent).toContain(S.noCalls));
  const stale = S.stale(OFFLINE, timeOfDay(Date.now()));
  const refresh = [...root.querySelectorAll('button')].find((el: Any) => el.textContent === S.refresh);
  const notice = root.querySelector('.read-feedback');
  const results = root.querySelector('.uresults');

  available = false;
  refresh.click();
  await vi.waitFor(() => expect(notice.textContent).toContain(stale));
  expect(notice.textContent).toContain(aggregate.from);
  expect(notice.textContent).toContain(aggregate.to);
  expect(results.contains(notice)).toBe(false);
  expect(results.classList.contains('u-stale')).toBe(true);
  expect(document.querySelector('.toast')).toBeNull();

  // Repeated failures update the same region without adding notifications.
  refresh.click();
  await vi.waitFor(() => expect(notice.textContent).toContain(stale));
  expect(document.querySelector('.toast')).toBeNull();

  available = true;
  notice.querySelector('button').click();
  await vi.waitFor(() => expect(results.classList.contains('u-stale')).toBe(false));
  expect(notice.textContent).toBe('');
});

it('shows no dates until a reading gives them, and keeps them through a later failure', async () => {
  available = false;
  const { root } = mount();
  const dates = root.querySelector('.date-range').parentElement;
  const refresh = [...root.querySelectorAll('button')].find((el: Any) => el.textContent === S.refresh);
  await vi.waitFor(() => expect(root.textContent).toContain(OFFLINE));
  expect(dates.hidden).toBe(true);
  available = true;
  refresh.click();
  await vi.waitFor(() => expect(dates.hidden).toBe(false));
  available = false;
  refresh.click();
  await vi.waitFor(() => expect(root.textContent).toContain(S.stale(OFFLINE, timeOfDay(Date.now()))));
  expect(dates.hidden).toBe(false);
});

it('names an unlimited range from the earliest record to today', async () => {
  usage = { ...aggregate, from: null, to: null };
  const { root } = mount();
  await vi.waitFor(() => expect(root.querySelector('.date-range').parentElement.hidden).toBe(false));
  const [from, to] = [...root.querySelectorAll('.date-range-end .date-full')].map((el: Any) => el.textContent);
  expect(from).toBe(COMMON.earliest);
  expect(to).toBe(calendarDay('2026-11-02'));
});

it('offers no granularity that splits the range into more than MAX_BUCKETS bars, and moves a pick that stops fitting to the finest that does', async () => {
  const { root } = mount();
  await vi.waitFor(() => expect(requested.length).toBe(1));
  const [ranges, , buckets] = root.querySelectorAll('.segwrap');
  const button = (wrap: Any, label: string) => [...wrap.children].find((el: Any) => el.textContent === label);
  const minute = button(buckets, S.bucketMinute), hour = button(buckets, S.bucketHour);
  // seven days by the minute is more bars than the chart draws; by the hour it is not
  expect(7 * 24 * 60).toBeGreaterThan(MAX_BUCKETS);
  expect(minute.disabled).toBe(true);
  expect(minute.title).toBe(S.bucketTooFine(MAX_BUCKETS));
  expect(hour.disabled).toBe(false);

  button(ranges, S.presetToday).click();
  await vi.waitFor(() => expect(requested.length).toBe(2));
  expect(minute.disabled).toBe(false);
  minute.click();
  await vi.waitFor(() => expect(requested.at(-1).get('bucket')).toBe('minute'));

  button(ranges, S.preset90).click();
  await vi.waitFor(() => expect(requested.at(-1).get('days')).toBe('90'));
  expect(requested.at(-1).get('bucket')).toBe('hour');
  expect(hour.classList.contains('active')).toBe(true);
});

it('lists usage by World under the names /api/worlds gives, ids for Worlds it no longer lists, and the unattributed part last', async () => {
  const group = (key: string, calls: number, cost: number) => ({ key, calls, cost, promptTokens: 0, completionTokens: 0, cacheHitRate: null });
  usage = { ...aggregate, byWorld: [group('qq', 3, 2), group('removed-world', 1, 1)], unattributed: group('unattributed', 2, 0.5) };
  worlds = [{ id: 'qq', label: 'QQ chats' }];
  const { root } = mount();
  [...root.querySelectorAll('button')].find((el: Any) => el.textContent === S.byWorld).click();
  const firstCells = () => [...root.querySelectorAll('tbody tr')].map((row: Any) => row.children[0].textContent);
  await vi.waitFor(() => expect(firstCells()).toEqual(['QQ chats qq', 'removed-world', S.unattributed]));
});

it('splits the time series by World under the names /api/worlds gives, with model but never with call purpose, and not for call counts', async () => {
  const accum = (calls: number, cost: number) => ({ calls, cost, promptTokens: 0, completionTokens: 0 });
  const group = (key: string, calls: number, cost: number) => ({ key, ...accum(calls, cost), cacheHitRate: null });
  usage = {
    ...aggregate, totals: group('total', 3, 3),
    series: [{
      bucket: '2026-11-01', ...accum(3, 3), byRole: {}, byModel: { m: accum(3, 3) }, byRoleModel: {},
      byWorld: { qq: accum(2, 2) }, unattributed: accum(1, 1), byWorldModel: { qq: { m: accum(2, 2) } }, unattributedByModel: { m: accum(1, 1) },
    }],
    byModel: [group('m', 3, 3)], byWorld: [group('qq', 2, 2)], unattributed: group('unattributed', 1, 1),
  };
  worlds = [{ id: 'qq', label: 'QQ chats' }];
  const { root } = mount();
  const button = (label: string): Any => [...root.querySelectorAll('button')].find((el: Any) => el.textContent === label);
  const [role, world, model] = [S.dimRole, S.dimWorld, S.dimModel].map(button);
  const pressed = () => [role, world, model].map((el: Any) => el.getAttribute('aria-pressed'));
  const legend = () => [...root.querySelectorAll('.leglbl')].map((el: Any) => el.textContent);
  await vi.waitFor(() => expect(root.querySelector('.uchart svg')).not.toBeNull());
  role.click();
  model.click();
  world.click();
  expect(pressed()).toEqual(['false', 'true', 'true']);
  await vi.waitFor(() => expect(legend()).toEqual(['QQ chats\u2003m', `${S.unattributed}\u2003m`]));
  button(S.cardCalls).click();
  expect(world.disabled).toBe(true);
  expect(legend()).toEqual(['m']);
  button(S.metricCost).click();
  role.click();
  expect(pressed()).toEqual(['true', 'false', 'true']);
});

it('writes a week by its first and last day, with the second year only when the week crosses into it', async () => {
  const { bucketFull, bucketLabel, bucketSpan } = (await import('../../src/web/client/features/usage/chart.ts')) as Any;
  expect(['2026-12-21', '2026-12-28'].map((day: Any) => bucketFull(day, 'week'))).toEqual(['2026-12-21 — 12-27', '2026-12-28 — 2027-01-03']);
  expect([bucketSpan('2026-12-28', 'week'), bucketSpan('2026-12-28', 'day'), bucketLabel('2026-12-28', 'week')]).toEqual(['12-28 — 01-03', '12-28', '12-28']);
});

it('draws at most as many World colours as the palette has, folding the smallest into one labelled part whose value is their sum', async () => {
  const { dimParts, compVal, compLabel, FOLD_KEY } = (await import('../../src/web/client/features/usage/chart.ts')) as Any;
  const { U_PALETTE } = (await import('../../src/web/client/features/usage/labels.ts')) as Any;
  const n = U_PALETTE.length;
  const keys = Array.from({ length: n + 1 }, (_, i) => `w${i}`);
  const d = { byWorld: keys.map((key: string, i: number) => ({ key, calls: 1, cost: n + 1 - i })) };
  const parts = dimParts(d, 'world', 'cost');
  expect(parts.map((part: Any) => part.key)).toEqual([...keys.slice(0, n - 1), FOLD_KEY]);
  const point = { bucket: '2026-11-01', byWorld: Object.fromEntries(keys.map((key: Any) => [key, { cost: 1 }])) };
  expect(compVal(point, [parts.at(-1)], 'cost')).toBe(2);
  expect(compLabel(d, [parts.at(-1)])).toBe(S.foldLabel(2));
});

it('names what a folded legend item stands for in its hint, one World to a line', async () => {
  const { U_PALETTE } = (await import('../../src/web/client/features/usage/labels.ts')) as Any;
  const keys = Array.from({ length: U_PALETTE.length + 1 }, (_, i) => `w${i}`);
  // w0 costs the most, so the last two Worlds are the ones folded
  const accum = (i: number) => ({ calls: 1, cost: keys.length - i, promptTokens: 0, completionTokens: 0 });
  const total = { calls: keys.length, cost: keys.reduce((sum: number, _: Any, i: number) => sum + accum(i).cost, 0), promptTokens: 0, completionTokens: 0 };
  usage = {
    ...aggregate, totals: { key: 'total', ...total, cacheHitRate: null },
    series: [{ bucket: '2026-11-01', ...total, byRole: {}, byModel: {}, byRoleModel: {}, byWorld: Object.fromEntries(keys.map((key: string, i: number) => [key, accum(i)])) }],
    byWorld: keys.map((key: string, i: number) => ({ key, ...accum(i), cacheHitRate: null })),
  };
  worlds = [{ id: keys.at(-1), label: 'Last World' }];
  const { root } = mount();
  await vi.waitFor(() => expect(root.querySelector('.uchart svg')).not.toBeNull());
  [...root.querySelectorAll('button')].find((el: Any) => el.textContent === S.dimWorld).click();
  const folded = () => [...root.querySelectorAll('.legitem')].find((el: Any) => el.textContent === S.foldLabel(2));
  await vi.waitFor(() => expect(folded()?.title.split('\n')).toEqual([keys.at(-2), 'Last World']));
});

it('offers only a day or coarser over a custom range with an open end, which may reach back to the first record', () => {
  expect(['minute', 'hour', 'day', 'week', 'month', 'auto'].filter((unit: Any) => bucketFits(unit, NaN))).toEqual(['day', 'week', 'month', 'auto']);
});

it('keeps the folded and unattributed World parts neutral when they are split again by model', async () => {
  const { compositeColors, compId, FOLD_KEY, UNATTRIBUTED_KEY } = (await import('../../src/web/client/features/usage/chart.ts')) as Any;
  const { hexToHsl } = (await import('../../src/web/client/theme/palette.ts')) as Any;
  const token = (name: string) => ({ 'ink-dim': '#7b7974', 'line-strong': '#5f5e5a' } as Record<string, string>)[name] ?? '#336699';
  const models = [{ dim: 'model', key: 'm1' }, { dim: 'model', key: 'm2' }];
  const fold = { dim: 'world', key: FOLD_KEY, keys: ['a', 'b'] };
  const rest = { dim: 'world', key: UNATTRIBUTED_KEY };
  const colors = compositeColors([fold, rest].flatMap((world) => models.map((model) => [world, model])), ['world', 'model'], token);
  const saturation = (comp: Any) => Number(/^hsl\(\d+,(\d+)%/.exec(colors[compId(comp)])![1]);
  for (const model of models) {
    expect(saturation([fold, model])).toBeLessThanOrEqual(Math.round(hexToHsl('#7b7974').s));
    expect(saturation([rest, model])).toBeLessThanOrEqual(Math.round(hexToHsl('#5f5e5a').s));
  }
});
