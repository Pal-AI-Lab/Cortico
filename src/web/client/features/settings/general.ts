import { LANGUAGES, LANGUAGE_NAMES, languageTag } from '../../../../core/language.ts';
import { LANGUAGE, saveLanguage, type Language } from '../../core/language.ts';
import { MOTION_CHOICES, motionChoice, setMotionChoice } from '../../core/motion-level.ts';
import { post } from '../../core/api.ts';
import type { FeatureContext } from '../feature.ts';
import { S } from './strings.ts';

export function mountGeneral(ctx: FeatureContext): void {
  const { ui, root, signal } = ctx;
  const win = root.ownerDocument.defaultView!;
  // 同页别处都是档案卡:标题与说明的字体从卡片来,这里自己写 h3/p 会与它们对不齐。
  const sheet = ui.sheet({ title: S.language, en: 'language', desc: S.languageDesc });
  const group = ui.h('div', 'rowbar');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', S.language);
  sheet.body.appendChild(group);
  root.append(sheet.el);
  for (const language of LANGUAGES) {
    const button = ui.h('button', 'btn', LANGUAGE_NAMES[language]);
    button.type = 'button';
    button.lang = languageTag(language);
    button.setAttribute('aria-pressed', String(language === LANGUAGE));
    button.disabled = language === LANGUAGE;
    button.addEventListener('click', () => { void changeLanguage(language).catch(ctx.onError); }, { signal });
    group.append(button);
  }

  const motion = ui.sheet({ title: S.motion, en: 'motion', desc: S.motionDesc });
  const names = { system: S.motionSystem, high: S.motionHigh, medium: S.motionMedium, low: S.motionLow };
  motion.body.append(ui.segmented(MOTION_CHOICES.map((value) => ({ value, label: names[value] })), { value: motionChoice(win), onSelect: (value) => setMotionChoice(win, value) }).el);
  root.append(motion.el);

  if (ctx.capabilities.auth) {
    const access = ui.sheet({ title: S.access, en: 'access', desc: S.accessDesc });
    const signOut = ui.h('button', 'btn', S.signOut);
    signOut.type = 'button';
    signOut.addEventListener('click', () => {
      void post('/api/auth/logout', {}, { signal }).then(() => win.location.reload()).catch(ctx.onError);
    }, { signal });
    access.body.appendChild(signOut);
    root.append(access.el);
  }

  async function changeLanguage(language: Language): Promise<void> {
    if (!await ui.confirm({ title: S.reloadTitle, body: S.reloadBody }) || signal.aborted) return;
    saveLanguage(language, win.localStorage);
    win.location.reload();
  }
}
