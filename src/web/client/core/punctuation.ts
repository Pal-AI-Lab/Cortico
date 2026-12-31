/**
 * The marks that put pieces of text on one line, in the page's language: `joined` a comma between things that stand side
 * by side, `listed` the mark between the items of a list, `named` a colon between a name and what is said of it,
 * `noted` brackets round an addition. Text with no Chinese or Japanese in it takes half-width marks on every page.
 */
import { LANGUAGE } from './language.ts';

const CHINESE = LANGUAGE === 'zh' || LANGUAGE === 'zh-Hant', FULL = CHINESE || LANGUAGE === 'ja';

/** The space between a reading and its share of the whole, or the parts of a legend's name. */
export const GAP = '\u2003';

/** Whether this text takes full-width marks. */
const full = (...parts: readonly string[]): boolean => FULL && parts.some((part) => /[\u3040-\u30ff\u3400-\u9fff]/.test(part));

function between(parts: readonly (string | number | null | undefined | false)[], mark: string): string {
  const shown = parts.filter(Boolean).map(String);
  return shown.join(full(...shown) ? mark : ', ');
}

export const joined = (...parts: readonly (string | number | null | undefined | false)[]): string =>
  between(parts, CHINESE ? '，' : '、');

export const listed = (...parts: readonly string[]): string => between(parts, '、');

export const named = (name: string, value: string): string =>
  name + (full(name, value) ? '：' : LANGUAGE === 'fr' ? '\u00a0: ' : ': ') + value;

export const noted = (text: string, note: string | null | undefined): string =>
  !note ? text : full(text, note) ? `${text}（${note}）` : `${text}${LANGUAGE === 'ko' ? '' : ' '}(${note})`;

/** A provider's name with its model after it, fainter. */
export function withModel(doc: Document, name: string, model: string | null | undefined): (string | Node)[] {
  if (!model) return [name];
  const el = doc.createElement('span');
  el.className = 'model-note';
  el.textContent = model;
  return [name, ' ', el];
}
