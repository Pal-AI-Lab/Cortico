/** Days and moments as the page's language writes them. */
import { LANGUAGE } from '../core/language.ts';
import { dayStart } from './format.ts';

/** `2026-12-19` as the language writes a day (12/19/2026, 19.12.2026); without its year, 12/19. '—' for no day. */
export function calendarDay(day: string, year = true): string {
  const at = dayStart(day);
  if (Number.isNaN(at)) return '—';
  return new Intl.DateTimeFormat(LANGUAGE, { month: 'numeric', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(at);
}

/** The time of day of a moment on this computer's clock, to the second. */
export const timeOfDay = (at: Date | string | number): string =>
  new Date(at).toLocaleTimeString(LANGUAGE, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
