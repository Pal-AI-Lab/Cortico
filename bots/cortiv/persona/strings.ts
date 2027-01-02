/** Persona 的面板标题、后台构思配置与会话名给 WebUI 的文案。 */
import { pick, type Language, type LanguageTable } from 'cortico/core/language.ts';
import { zhHant } from './strings.zh-Hant.ts';
import { ja } from './strings.ja.ts';
import { ko } from './strings.ko.ts';
import { fr } from './strings.fr.ts';
import { de } from './strings.de.ts';
import { es419 } from './strings.es-419.ts';
import { ptBR } from './strings.pt-BR.ts';
import { it } from './strings.it.ts';
import { ru } from './strings.ru.ts';

const zh = {
  memory: 'Memory',
  cognitionTitle: '后台构思（代想）',
  cognitionDesc: '允许 World 请求后台构思并接收结果。同一时刻处理一项，前台继续运行。费用与用量记入“代想”session。',
  cognitionEnabled: '允许 World 请托后台思考',
  cognitionEnabledDesc: '打开后，World 可以请 bot 想事情（如 Minecraft 的蓝图设计），用主档模型，最多 8 轮工具循环，整体 15 分钟封顶。关闭后 World 看不到这个能力，各自改用自己的办法。改完立刻生效。',
  dreamSession: '梦（交接后台整理）',
  cognitionSession: '代想（World 请托的后台构思）',
};
export const en: typeof zh = {
  memory: 'Memory',
  cognitionTitle: 'Background thinking',
  cognitionDesc: 'Lets Worlds ask for thinking in the background and receive the result. One request is handled at a time while the foreground keeps running. Cost and usage count toward the “Background thinking” session.',
  cognitionEnabled: 'Let Worlds ask for background thinking',
  cognitionEnabledDesc: 'When on, a World can ask the bot to think something through (such as a Minecraft blueprint) with the main model, for up to 8 tool rounds and 15 minutes in total. When off, Worlds do not see this ability and use their own fallback. Takes effect at once.',
  dreamSession: 'Dream (tidying after a handoff)',
  cognitionSession: 'Background thinking (asked for by a World)',
};

const table: LanguageTable<typeof zh> = {
  zh, en, 'zh-Hant': zhHant, ja, ko, fr, de, 'es-419': es419, 'pt-BR': ptBR, it, ru,
};
export const cortivText = (language: Language): typeof zh => pick(language, table);
