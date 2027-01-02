/** Wording for a message a program wrote for itself. */
import { LANGUAGE } from '../core/language.ts';
import { S } from './strings.ts';

/** A program's own message, a code or a stack's first line. */
const RAW = /^(HTTP \d|E[A-Z]{3,}\b|\w*(Error|Exception)(:|$)|fetch failed|(spawn|connect|listen|read|write) E[A-Z]|(spawn|request to|getaddrinfo) |npm (ERR|error)|Revision conflict|(GET|POST) \S+ |Unexpected (token|end|identifier|non-whitespace|string|number)|Cannot (read|set) propert|signal (timed out|is aborted)|The (operation was|user) aborted|This operation was aborted|socket hang up|[\w.]+ is not (defined|a function|iterable)$)/;
const LATIN = new Set<string>(['en', 'fr', 'de', 'es-419', 'pt-BR', 'it']);

/**
 * Puts what a person can read before a message of a program's own or one left in English, the original after it.
 * `reading`: the text says why something could not be read, not why what the person did failed.
 */
export function readable(text: string, reading = false): string {
  const raw = RAW.test(text) || (!LATIN.has(LANGUAGE) && !/[^\x00-\x7f]/.test(text) && /\w/.test(text));
  return raw ? (reading ? S.unread : S.failed)(text) : text;
}
