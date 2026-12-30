/**
 * 市场按热门、上升最快、好评排序用的数。输入是市场列表里每个包的 `downloads.recent`(最近一段)、`downloads.previous`
 * (再往前一段)与首次发布时间，窗口在搜索回应的 `index.window`;一段几天由索引仓定，这里从窗口的日期读出来。
 */
const DAY_MS = 86_400_000;
const RISING_MIN = 50, RISING_FLOOR = 25;

export interface Stats {
  /** 一段的天数 */
  days: number;
  /** 最近一段的最后一刻(UTC 那天的 23:59:59,毫秒):榜单按这时算包的年龄，不按打开页面的时间 */
  end: number;
  /** 最近一段的下载量 */
  recent: ReadonlyMap<string, number>;
  /** 再往前一段的下载量 */
  previous: ReadonlyMap<string, number>;
  /** 首次发布时间(ISO) */
  created: ReadonlyMap<string, string>;
}

/** 赞占比的 Wilson 置信下界(95%):票少的包不会因为一两票全赞排到前面。没有票时是 0。 */
export function wilsonLower(up: number, down: number): number {
  const n = up + down;
  if (!n) return 0;
  const z = 1.96, p = up / n, z2 = z * z;
  return (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / (1 + z2 / n);
}

const age = (stats: Pick<Stats, 'created'>, name: string, now: number) => {
  const created = stats.created.get(name);
  return created ? now - Date.parse(created) : Infinity;
};

/**
 * 上升的倍数：最近一段比再往前一段，前一段按至少 RISING_FLOOR 算；首发不满两段、最近一段不到 RISING_MIN 次的
 * 不算上升(0)。「全部」页按上升最快排序也用它。
 */
export function risingValue(stats: Pick<Stats, 'days' | 'recent' | 'previous' | 'created'>, name: string, now: number): number {
  const recent = stats.recent.get(name) ?? 0;
  if (recent < RISING_MIN || age(stats, name, now) < 2 * stats.days * DAY_MS) return 0;
  return recent / Math.max(stats.previous.get(name) ?? 0, RISING_FLOOR);
}

/** 地址指的是 SVG(`…/x.svg`,或市场文件 `market-file?path=a%2F….svg`):头像据此等页面上第一张位图到了再显示。 */
export const isSvgUrl = (src: string) => /\.svg(\?|#|$)|%2[Ff][^&]*\.svg/.test(src);

/** 统计只用到的那几个字段；不引扩展页的类型，Node 侧的测试也能直接引这个文件 */
interface StatsHit { name: string; downloads: { recent?: number; previous?: number }; created?: string }

/** 没有窗口(市场数据读不到、列表退回 npm 搜索)时是 undefined:榜单与按热门、上升排序都不出。 */
export function statsOf(hits: readonly StatsHit[], window: { from: string; to: string } | undefined): Stats | undefined {
  if (!window) return undefined;
  const recent = new Map<string, number>(), previous = new Map<string, number>(), created = new Map<string, string>();
  for (const hit of hits) {
    recent.set(hit.name, hit.downloads.recent ?? 0);
    previous.set(hit.name, hit.downloads.previous ?? 0);
    if (hit.created) created.set(hit.name, hit.created);
  }
  const days = Math.round((Date.parse(window.to) - Date.parse(window.from)) / 86_400_000) + 1;
  return { days, end: Date.parse(`${window.to}T23:59:59Z`), recent, previous, created };
}
