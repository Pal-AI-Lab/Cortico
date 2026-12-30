/**
 * The marks that put pieces of text on one line, in the page's language: `joined` a comma between things that stand side
 * by side, `named` a colon between a name and what is said of it, `noted` brackets round an addition.
 */
import { LANGUAGE } from './language.ts';

const CHINESE = LANGUAGE === 'zh' || LANGUAGE === 'zh-Hant', FULL = CHINESE || LANGUAGE === 'ja';

/** The space between a reading and its share of the whole, or the parts of a legend's name. */
export const GAP = '\u2003';

export const joined = (...parts: readonly (string | number | null | undefined | false)[]): string =>
  parts.filter(Boolean).join(CHINESE ? '，' : LANGUAGE === 'ja' ? '、' : ', ');

export const named = (name: string, value: string): string =>
  name + (FULL ? '：' : LANGUAGE === 'fr' ? '\u00a0: ' : ': ') + value;

export const noted = (text: string, note: string | null | undefined): string =>
  !note ? text : FULL ? `${text}（${note}）` : `${text}${LANGUAGE === 'ko' ? '' : ' '}(${note})`;
