import { LANGUAGES, LANGUAGE_NAMES, languageTag } from '../../../../core/language.ts';
import { LANGUAGE, saveLanguage, type Language } from '../../core/language.ts';
import { MOTION_CHOICES, motionChoice, setMotionChoice } from '../../core/motion-level.ts';
import { post } from '../../core/api.ts';
import { settingRow } from '../../../shared/setting-row.ts';
import type { FeatureContext } from '../feature.ts';
import { S } from './strings.ts';

export function mountGeneral(ctx: FeatureContext): void {
  const { ui, root, signal } = ctx;
  const win = root.ownerDocument.defaultView!;
  const language = ui.select({
    options: LANGUAGES.map((value) => ({ value, label: LANGUAGE_NAMES[value] })),
    value: LANGUAGE,
    onChange: (value) => { void changeLanguage(value as Language).catch(ctx.onError); },
  });
  for (const option of language.options) option.lang = languageTag(option.value as Language);
  language.setAttribute('aria-label', S.language);

  const names = { system: S.motionSystem, high: S.motionHigh, medium: S.motionMedium, low: S.motionLow };
  const motion = ui.segmented(MOTION_CHOICES.map((value) => ({ value, label: names[value] })), { value: motionChoice(win), onSelect: (value) => setMotionChoice(win, value) });
  root.append(settingRow(ui, S.language, [language], [S.languageDesc]).row, settingRow(ui, S.motion, [motion.el], [S.motionDesc]).row);

  if (ctx.capabilities.auth) {
    const signOut = ui.button(S.signOut, {
      onClick: () => { void post('/api/auth/logout', {}, { signal }).then(() => win.location.reload()).catch(ctx.onError); },
    });
    root.append(settingRow(ui, S.access, [signOut], [S.accessDesc]).row);
  }

  async function changeLanguage(next: Language): Promise<void> {
    if (next === LANGUAGE) return;
    if (!await ui.confirm({ title: S.reloadTitle, body: S.reloadBody }) || signal.aborted) {
      language.value = LANGUAGE;
      return;
    }
    saveLanguage(next, win.localStorage);
    win.location.reload();
  }
}
