/**
 * 把扩展的样式表限定在它自己的面板、页头插槽与浮层里。样式规则包进 `@scope`:起点是带页 id 标记的元素,
 * 到宿主画的错误卡为止。`@scope` 里放不下的规则留在外层;`@import` 与 `@charset` 丢弃,构造样式表不收它们。
 */

/** 标在扩展样式的作用起点上,值是页 id:面板的根、页头插槽、面板打开的浮层。 */
export const EXTENSION_PAGE_ATTR = 'data-ext-page';
/** 标在扩展区域里由宿主画的内容上,扩展样式到它为止。 */
export const HOST_VIEW_ATTR = 'data-host-view';

const HOISTED = /^@(-webkit-)?keyframes\b|^@(font-face|property|counter-style|font-palette-values|font-feature-values|namespace)\b/i;
const DROPPED = /^@(import|charset)\b/i;

export interface ScopedCss {
  css: string;
  /** 丢掉的顶层 `@import` 条数 */
  droppedImports: number;
}

export function scopeExtensionCss(source: string, pageId: string): ScopedCss {
  const hoisted: string[] = [];
  const scoped: string[] = [];
  let droppedImports = 0;
  for (const rule of topLevelRules(source.replace(/^\uFEFF/, ''))) {
    const head = rule.replace(/^(?:\s|\/\*[\s\S]*?\*\/)+/, '');
    if (!head) continue;
    if (DROPPED.test(head)) {
      if (/^@import\b/i.test(head)) droppedImports++;
    } else if (HOISTED.test(head) || /^@layer\b[^{]*;$/i.test(head)) {
      hoisted.push(head);
    } else {
      scoped.push(head);
    }
  }
  const root = `[${EXTENSION_PAGE_ATTR}="${pageId.replace(/["\\]/g, '\\$&')}"]`;
  const body = scoped.length ? `@scope (${root}) to ([${HOST_VIEW_ATTR}]) {\n${scoped.join('\n')}\n}` : '';
  return { css: [...hoisted, body].filter(Boolean).join('\n'), droppedImports };
}

/** 按顶层规则切开样式表;字符串、注释、转义与嵌套块里的分隔符不算。 */
function topLevelRules(css: string): string[] {
  const out: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 1;
    } else if (c === '"' || c === "'") {
      for (i++; i < css.length && css[i] !== c; i++) if (css[i] === '\\') i++;
    } else if (c === '\\') {
      i++;
    } else if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        out.push(css.slice(start, i + 1));
        start = i + 1;
      }
    } else if (c === ';' && depth === 0) {
      out.push(css.slice(start, i + 1));
      start = i + 1;
    }
  }
  const rest = css.slice(start);
  if (rest.trim()) out.push(rest);
  return out;
}
