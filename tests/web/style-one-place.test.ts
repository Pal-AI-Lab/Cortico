/**
 * One selector writes one property in one place: a second rule for the same selector, in the same file or another of the
 * same page, leaves the first one's value unseen. A selector inside a list counts for itself.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { hostSheets, panelSheets } from './support/stylesheets.ts';

type Rule = { context: string; selectors: string[]; properties: string[]; at: string };

const split = (text: string, separator: string): string[] => {
  const parts: string[] = [];
  let depth = 0, quote = '', from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === separator && !depth) { parts.push(text.slice(from, i)); from = i + 1; }
  }
  return [...parts, text.slice(from)];
};
const tidy = (text: string): string => text.trim().replace(/\s+/g, ' ').replace(/ ?([,>+~:]) ?/g, (all, c: string) => (c === ':' ? all : c)).replace(/"/g, "'");
/** A condition however it is spaced. */
const condition = (head: string): string => head.replace(/\s*([<>=:]+)\s*/g, '$1');
/** A selector however it is written: `.b.a.a` as `.a.b`, `:is(.a)` as `.a`. */
const plain = (selector: string): string => tidy(selector).replace(/:is\(([\w.-]+)\)/g, '$1')
  .replace(/(\.[\w-]+){2,}/g, (classes) => [...new Set(classes.match(/\.[\w-]+/g))].sort().join(''));
/** `inner` as it reads written out, nested in a rule for `outer`. */
const nested = (outer: string, inner: string): string => (inner.includes('&') ? inner.replaceAll('&', outer) : `${outer} ${inner}`);

function rulesOf(css: string, file: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
  const rules: Rule[] = [];
  const stack: Array<{ head: string; properties: string[]; at: string }> = [];
  let from = 0, depth = 0, quote = '';
  const declare = (chunk: string): void => {
    const property = /^\s*(-?[\w-]+)\s*:/.exec(chunk)?.[1];
    if (property && stack.length) stack.at(-1)!.properties.push(property);
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (depth) continue;
    if (c === '{') {
      const head = text.slice(from, i);
      stack.push({ head: tidy(head), properties: [], at: `${file}:${text.slice(0, i - head.trimStart().length + 1).split('\n').length}` });
      from = i + 1;
    } else if (c === ';' || c === '}') {
      declare(text.slice(from, i));
      from = i + 1;
      if (c !== '}') continue;
      const { head, properties, at } = stack.pop()!;
      const context = stack.filter((s) => s.head.startsWith('@')).map((s) => condition(s.head)).join(' / ');
      const selectors = [...stack.filter((s) => !s.head.startsWith('@')).map((s) => s.head), head]
        .map((one) => split(one, ',').map(tidy)).reduce((outer, inner) => outer.flatMap((o) => inner.map((i) => nested(o, i))));
      if (!head.startsWith('@') && !/@(-\w+-)?keyframes/.test(context) && properties.length) rules.push({ context, selectors: selectors.map(plain), properties, at });
    }
  }
  return rules;
}

const SIDES = ['top', 'right', 'bottom', 'left'];
const LONGHANDS: Record<string, string[]> = {
  padding: SIDES.map((s) => `padding-${s}`), margin: SIDES.map((s) => `margin-${s}`), inset: SIDES,
  'border-block': ['top', 'bottom'].flatMap((s) => ['width', 'style', 'color'].map((p) => `border-${s}-${p}`)),
  'border-inline': ['left', 'right'].flatMap((s) => ['width', 'style', 'color'].map((p) => `border-${s}-${p}`)),
  'padding-inline': ['padding-left', 'padding-right'], 'padding-block': ['padding-top', 'padding-bottom'],
  'margin-inline': ['margin-left', 'margin-right'], 'margin-block': ['margin-top', 'margin-bottom'],
  border: SIDES.flatMap((s) => ['width', 'style', 'color'].map((p) => `border-${s}-${p}`)),
  ...Object.fromEntries(SIDES.map((s) => [`border-${s}`, ['width', 'style', 'color'].map((p) => `border-${s}-${p}`)])),
  ...Object.fromEntries(['width', 'style', 'color'].map((p) => [`border-${p}`, SIDES.map((s) => `border-${s}-${p}`)])),
  background: ['color', 'image', 'position-x', 'position-y', 'size', 'repeat', 'clip', 'origin', 'attachment'].map((p) => `background-${p}`),
  'background-position': ['background-position-x', 'background-position-y'],
  'border-inline-start': ['width', 'style', 'color'].map((p) => `border-left-${p}`), 'border-inline-end': ['width', 'style', 'color'].map((p) => `border-right-${p}`),
  'border-block-start': ['width', 'style', 'color'].map((p) => `border-top-${p}`), 'border-block-end': ['width', 'style', 'color'].map((p) => `border-bottom-${p}`),
  'border-start-start-radius': ['border-top-left-radius'], 'border-start-end-radius': ['border-top-right-radius'], 'border-end-end-radius': ['border-bottom-right-radius'], 'border-end-start-radius': ['border-bottom-left-radius'],
  'grid-template': ['grid-template-rows', 'grid-template-columns', 'grid-template-areas'],
  font: ['font-size', 'font-family', 'font-weight', 'font-style', 'line-height'],
  flex: ['flex-grow', 'flex-shrink', 'flex-basis'], gap: ['row-gap', 'column-gap'], overflow: ['overflow-x', 'overflow-y'],
  outline: ['outline-width', 'outline-style', 'outline-color'],
  animation: ['name', 'duration', 'timing-function', 'delay', 'iteration-count', 'direction', 'fill-mode', 'play-state'].map((p) => `animation-${p}`),
  mask: ['image', 'position', 'size', 'repeat'].map((p) => `mask-${p}`), 'place-items': ['align-items', 'justify-items'], 'place-content': ['align-content', 'justify-content'],
  'inset-inline': ['left', 'right'], 'inset-block': ['top', 'bottom'], 'flex-flow': ['flex-direction', 'flex-wrap'], 'text-decoration': ['text-decoration-line', 'text-decoration-color', 'text-decoration-style'],
  'border-radius': ['top-left', 'top-right', 'bottom-right', 'bottom-left'].map((c) => `border-${c}-radius`), 'grid-area': ['grid-row-start', 'grid-row-end', 'grid-column-start', 'grid-column-end'],
  ...Object.fromEntries(['margin', 'padding'].flatMap((p) => [[`${p}-inline-start`, [`${p}-left`]], [`${p}-inline-end`, [`${p}-right`]], [`${p}-block-start`, [`${p}-top`]], [`${p}-block-end`, [`${p}-bottom`]]])),
  'inset-inline-start': ['left'], 'inset-inline-end': ['right'], 'inset-block-start': ['top'], 'inset-block-end': ['bottom'], 'inline-size': ['width'], 'block-size': ['height'],
  'grid-row': ['grid-row-start', 'grid-row-end'], 'grid-column': ['grid-column-start', 'grid-column-end'], 'place-self': ['align-self', 'justify-self'],
  'list-style': ['list-style-type', 'list-style-position', 'list-style-image'],
  transition: ['transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay'],
};

function writtenTwice(rules: Rule[]): string[] {
  const seen = new Map<string, Rule>(), found = new Set<string>();
  for (const rule of rules) for (const selector of new Set(rule.selectors)) for (const property of rule.properties) {
    for (const part of LONGHANDS[property] ?? [property]) {
      const key = `${rule.context}|${selector}|${part}`, first = seen.get(key);
      if (first && first !== rule) found.add(`${selector} { ${property} } ${first.at} ${rule.at}`);
      else seen.set(key, rule);
    }
  }
  return [...found];
}

/** A rule for a narrow window or a finger that a later rule for the same selector, outside any condition, covers. */
function covered(rules: Rule[]): string[] {
  const early = new Map<string, Rule>(), found = new Set<string>();
  for (const rule of rules) for (const selector of new Set(rule.selectors)) for (const property of rule.properties) {
    for (const part of LONGHANDS[property] ?? [property]) {
      const key = `${selector}|${part}`;
      if (/@(media|container)/.test(rule.context)) early.set(key, rule);
      else if (early.has(key)) found.add(`${selector} { ${property} } ${early.get(key)!.at} ${rule.at}`);
    }
  }
  return [...found];
}

it('finds a property that a selector writes twice, and lets states, other contexts and other sides be', () => {
  const twice = (css: string): string[] => writtenTwice(rulesOf(css, 'a.css'));
  expect(twice('.a { padding: 1px }\n.b, .a { padding-top: 2px }')).toEqual(['.a { padding-top } a.css:1 a.css:2']);
  expect(twice('.a { color: red } .a:hover { color: blue } @media (width > 1px) { .a { color: green } }')).toEqual([]);
  expect(twice('.a { padding-top: 1px } .a { padding-bottom: 1px }')).toEqual([]);
  expect(twice('.a.b { color: red } .b.a { color: blue }')).toHaveLength(1);
  expect(twice('.a { .b { color: red } &:hover { color: red } } .a .b { color: blue }')).toHaveLength(1);
  expect(twice('@media (width<9px) { .a { color: red } } @media (width < 9px) { .a { color: blue } }')).toHaveLength(1);
  const late = (css: string): string[] => covered(rulesOf(css, 'a.css'));
  expect(late('@media (width < 9px) { .a { gap: 1px } }\n.a { column-gap: 2px }')).toEqual(['.a { column-gap } a.css:1 a.css:2']);
  expect(late('@media (width < 9px) { .a { gap: 1px } } @supports (gap: 1px) { :is(.a) { gap: 2px } }')).toHaveLength(1);
  expect(late('.a { gap: 2px } @media (width < 9px) { .a { gap: 1px } }')).toEqual([]);
});

it('each selector writes each property in one place, a narrow page\'s rule after the general one', () => {
  const host = hostSheets().flatMap((file) => rulesOf(readFileSync(file, 'utf8'), file));
  expect(host.length).toBeGreaterThan(500);
  expect(writtenTwice(host)).toEqual([]);
  expect(covered(host)).toEqual([]);
  for (const file of panelSheets()) expect(writtenTwice(rulesOf(readFileSync(file, 'utf8'), file))).toEqual([]);
});
