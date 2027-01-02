/** A session's names in the interface languages travel with its reading. */
import { expect, it } from 'vitest';
import { SessionTracker } from '../../src/core/sessions.ts';
import { LANGUAGES, perLanguage } from '../../src/core/language.ts';
import { cortivText } from '../../bots/cortiv/persona/strings.ts';
import { soulmateText } from '../../bots/corti-soulmate/persona/strings.ts';

it('keeps the declared names beside the default one', () => {
  const tracker = new SessionTracker('UTC');
  const labels = perLanguage((l) => soulmateText(l).dreamSession);
  tracker.open('dream', labels.zh, { labels });
  tracker.open('main', 'main');
  const [main, dream] = tracker.list().sort((a, b) => a.id.localeCompare(b.id) * -1);
  expect(dream!.labels?.de).toBe('Traum (Aufräumen nach der Übergabe)');
  expect(main).not.toHaveProperty('labels');
});

it('names every background session in every language', () => {
  for (const language of LANGUAGES) {
    for (const name of [soulmateText(language).dreamSession, soulmateText(language).dreaming, cortivText(language).dreamSession, cortivText(language).cognitionSession]) {
      expect(name).toBeTruthy();
      if (!['zh', 'zh-Hant', 'ja'].includes(language)) expect(name).not.toMatch(/[\u3400-\u9fff]/);
    }
  }
});
