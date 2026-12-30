/**
 * How much the WebUI moves: 'low', 'medium' or 'high'. The choice is 'system' (the default: 'low' when
 * the system asks for reduced motion, 'high' otherwise) or one of the levels, kept per browser.
 * `watchMotion` writes the level on the root element as `data-motion`, which the stylesheets read, and
 * keeps it current as the system setting changes; scripts ask `motionLevel`.
 */

export type MotionLevel = 'low' | 'medium' | 'high';
export type MotionChoice = 'system' | MotionLevel;
export const MOTION_CHOICES: readonly MotionChoice[] = ['system', 'high', 'medium', 'low'];

const QUERY = '(prefers-reduced-motion: reduce)';
const STORAGE_KEY = 'cortico.webui.motion';
const choices = new WeakMap<Window, MotionChoice>();
const watched = new WeakSet<Window>();

const choiceOf = (value: unknown): MotionChoice => (MOTION_CHOICES.includes(value as MotionChoice) ? value as MotionChoice : 'system');

export function motionChoice(win: Window): MotionChoice {
  return choices.get(win) ?? 'system';
}

/** The level for `win`: its choice, or the system's when the choice is 'system'. */
export function motionLevel(win: Window | null | undefined): MotionLevel {
  if (!win) return 'high';
  const choice = motionChoice(win);
  return choice !== 'system' ? choice : win.matchMedia?.(QUERY).matches ? 'low' : 'high';
}

const apply = (win: Window): void => { win.document.documentElement.dataset.motion = motionLevel(win); };

/** Applies `choice` and keeps it for this browser; anything but a choice counts as 'system'. */
export function setMotionChoice(win: Window, choice: unknown): void {
  const next = choiceOf(choice);
  choices.set(win, next);
  if (watched.has(win)) apply(win);
  try { win.localStorage.setItem(STORAGE_KEY, next); } catch { /* without storage it lasts this session */ }
}

/** Takes the kept choice and writes `data-motion` on the root, now and whenever the level changes. */
export function watchMotion(win: Window): void {
  if (watched.has(win)) return;
  watched.add(win);
  try { choices.set(win, choiceOf(win.localStorage.getItem(STORAGE_KEY))); } catch { /* the system decides */ }
  apply(win);
  win.matchMedia?.(QUERY).addEventListener?.('change', () => apply(win));
}
