/**
 * Core、Persona 和 World 用 JSON Schema 声明配置，WebUI 读取声明生成表单。
 * 支持 integer、number、boolean、string（含 enum / x-options）与二元数组
 * （prefixItems，或 items + minItems=maxItems=2）；其他类型只读。
 * 扩展属性：
 * x-scale：显示值 = 存储值 / scale，提交时乘回 scale。
 * x-suffix：显示单位；x-hot=false：修改后需重启。
 * x-options：从 /api/config/options/:kind 获取当前选项，配置仍存字符串。
 * x-labels：选项值的显示名；x-multiple：从几个值里选多个，存成逗号分隔的字符串。
 * x-suggestions：候选值，也可以填别的；x-section：组内小标题。
 * x-path：选择本机路径；x-download：该路径对应的浏览器下载链接。
 * x-warning：打开或修改后会降低安全性的项，标题用警示色。
 */
import type { CoreConfig } from './types.ts';
import type { Language } from './language.ts';
import { validationText } from './strings.ts';

export interface ConfigProperty {
  type: 'integer' | 'number' | 'boolean' | 'string' | 'array' | 'object';
  title: string;
  description?: string;
  minimum?: number;
  maximum?: number;
  multipleOf?: number;
  enum?: string[];
  /** 未设置时实际生效的取值,界面用它显示没设过的项;不会写进配置 */
  default?: string | number | boolean;
  /** 2 元数组的元素声明 */
  items?: { type: 'integer' | 'number'; minimum?: number; maximum?: number };
  minItems?: number;
  maxItems?: number;
  /** 允许写 null(用于"留空＝关掉"这类项) */
  nullable?: boolean;
  'x-scale'?: number;
  'x-suffix'?: string;
  'x-hot'?: boolean;
  /** 打开或修改后会降低安全性;WebUI 用警示色显示标题 */
  'x-warning'?: boolean;
  /** 动态下拉的选项源 id;WebUI 打开下拉前现探 */
  'x-options'?: string;
  /** `enum`、`x-multiple` 或 `x-suggestions` 各个值的显示名;没写到的值原样显示 */
  'x-labels'?: Record<string, string>;
  /** 从 `values` 里选多个,最多 `max` 个。类型是 string,值以逗号连接;不同时写 `enum` */
  'x-multiple'?: { values: string[]; max?: number };
  /** 候选值:能选,也能填列表以外的。类型是 string,不校验取值;不同时写 `enum` */
  'x-suggestions'?: string[];
  /** 组内小标题:从这一项起归到它下面,相邻的同名项写一次标题。没有小标题的项排在组的最前面 */
  'x-section'?: string;
  /** 字符串路径的本机选择器。推荐目录只作部署提示与对话框起始位置。 */
  'x-path'?: {
    kind: 'file' | 'directory';
    extensions?: string[];
    recommendedDir?: string;
  };
  /** 由声明方提供的可信下载地址。 */
  'x-download'?: {
    href: string;
    label?: string;
  };
}

export interface ConfigGroupSchema {
  type: 'object';
  title: string;
  description?: string;
  /** 键是 cfg 中的点分路径。 */
  properties: Record<string, ConfigProperty>;
}

export interface ConfigGroup {
  /** 配置组的稳定 id，用于提交寻址；由所有者定义，可包含具体 Persona 名称。 */
  id: string;
  /** 所有者角色，不含具体实现名称；不同 Persona 的 owner 均为 persona。 */
  owner: 'core' | 'persona' | `world:${string}` | `provider:${string}`;
  schema: ConfigGroupSchema;
}

/** Persona 的配置组:固定的一组,或按请求语言生成的一组(各语言的 id 与取值范围相同)。 */
export type PersonaConfigGroups = readonly ConfigGroup[] | ((language: Language) => readonly ConfigGroup[]);

export function personaConfigGroups(groups: PersonaConfigGroups | undefined, language: Language): readonly ConfigGroup[] {
  return typeof groups === 'function' ? groups(language) : groups ?? [];
}

/** 扩展交来的配置组只在编译期受类型约束,运行期由这里判定形状。 */
export function isConfigGroup(value: unknown): value is ConfigGroup {
  if (!value || typeof value !== 'object') return false;
  const g = value as { id?: unknown; owner?: unknown; schema?: { properties?: unknown } | null };
  return typeof g.id === 'string' && g.id !== '' && typeof g.owner === 'string'
    && typeof g.schema?.properties === 'object' && g.schema.properties !== null;
}

export type ConfigValue = number | boolean | string | null | [number, number];
export type ConfigValues = Record<string, ConfigValue>;


export function getByPath(obj: Record<string, unknown>, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** 仅替换叶子属性，保留父对象引用供配置热更新使用。 */
export function setByPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const segs = path.split('.');
  const leaf = segs.pop()!;
  let cur: Record<string, unknown> = obj;
  for (const seg of segs) {
    const next = cur[seg];
    if (next == null || typeof next !== 'object') cur[seg] = {};
    cur = cur[seg] as Record<string, unknown>;
  }
  cur[leaf] = value;
}

/** 一组配置项的当前值(按 schema 的键从活配置里读) */
export function readGroupValues(cfg: CoreConfig, group: ConfigGroup, read?: (path:string)=>unknown): ConfigValues {
  const root = cfg as unknown as Record<string, unknown>;
  const out: ConfigValues = {};
  for (const [path, prop] of Object.entries(group.schema.properties)) {
    const raw = read ? read(path) : getByPath(root, path);
    if (prop.type === 'boolean') out[path] = raw === true;
    else if (prop.type === 'array') {
      const pair = Array.isArray(raw) ? raw : [0, 0];
      out[path] = [Number(pair[0]) || 0, Number(pair[1]) || 0];
    } else if (prop.type === 'string') out[path] = raw == null ? '' : String(raw);
    else if (raw == null) out[path] = prop.nullable ? null : 0;
    else out[path] = Number(raw);
  }
  return out;
}

/** `x-multiple` 的字符串里的各个值:去掉空白、空项和重复。 */
export function pickedValues(value: string): string[] {
  return [...new Set(value.split(',').map((part) => part.trim()).filter(Boolean))];
}

type ValidationText = ReturnType<typeof validationText>;

const numberIn = (
  raw: unknown,
  prop: ConfigProperty | NonNullable<ConfigProperty['items']>,
  label: string,
  integer: boolean,
  text: ValidationText,
): number | { error: string } => {
  let n = Number(raw);
  if (!Number.isFinite(n)) return { error: text.notNumber(label) };
  if (integer) n = Math.floor(n);
  if (prop.minimum != null && n < prop.minimum) return { error: text.below(label, prop.minimum) };
  if (prop.maximum != null && n > prop.maximum) return { error: text.above(label, prop.maximum) };
  return n;
};

/**
 * 按声明校验提交值。body 含组里未声明的键时整体拒绝，回执列出这些键和组里可写的键；
 * 末段与恰好一个声明键相同的未知键附上那个键。回执采用请求语言，默认中文。
 */
export function coerceGroupValues(
  group: ConfigGroup,
  body: Record<string, unknown>,
  language: Language = 'zh',
): { values: ConfigValues } | { error: string } {
  const text = validationText(language);
  const declared = Object.keys(group.schema.properties);
  const unknown = Object.keys(body).filter((key) => !Object.hasOwn(group.schema.properties, key));
  if (unknown.length > 0) {
    const tail = (key: string) => key.slice(key.lastIndexOf('.') + 1);
    const named = unknown.map((key) => {
      const hits = declared.filter((path) => tail(path) === tail(key));
      return hits.length === 1 ? text.didYouMean(key, hits[0]) : key;
    });
    return { error: text.unknownKeys(group.id, named.join(', '), declared.join(', ')) };
  }
  const out: ConfigValues = {};
  for (const [path, prop] of Object.entries(group.schema.properties)) {
    if (!(path in body)) continue;
    const raw = body[path];
    const label = prop.title;

    if (prop.type === 'boolean') {
      out[path] = raw === true;
      continue;
    }
    if (prop.type === 'string') {
      const s = String(raw ?? '');
      const multiple = prop['x-multiple'];
      if (multiple) {
        const picked = pickedValues(s);
        if (picked.some((value) => !multiple.values.includes(value))) return { error: text.notInEnum(label, multiple.values.join(' / ')) };
        if (multiple.max != null && picked.length > multiple.max) return { error: text.tooMany(label, multiple.max) };
        out[path] = picked.join(',');
        continue;
      }
      if (prop.enum && !prop.enum.includes(s)) {
        return { error: text.notInEnum(label, prop.enum.join(' / ')) };
      }
      out[path] = s;
      continue;
    }
    if (prop.type === 'array') {
      if (!Array.isArray(raw) || raw.length !== 2) return { error: text.needsPair(label) };
      const spec = prop.items ?? { type: 'number' as const };
      const integer = spec.type === 'integer';
      const first = numberIn(raw[0], spec, text.first(label), integer, text);
      if (typeof first !== 'number') return first;
      const second = numberIn(raw[1], spec, text.second(label), integer, text);
      if (typeof second !== 'number') return second;
      if (first > second) return { error: text.pairOrder(label) };
      out[path] = [first, second];
      continue;
    }
    if (prop.type === 'integer' || prop.type === 'number') {
      if (raw === null) {
        // 必须在数值转换前处理 null;Number(null) 会将清空请求转换为 0。
        if (!prop.nullable) return { error: text.empty(label) };
        out[path] = null;
        continue;
      }
      const n = numberIn(raw, prop, label, prop.type === 'integer', text);
      if (typeof n !== 'number') return n;
      out[path] = n;
      continue;
    }
    // 未支持的类型只读，不写回。
  }
  return { values: out };
}
