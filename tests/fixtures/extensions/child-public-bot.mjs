// 子进程里按启动器的步骤加载一个继承 Cormini 的 bot 包,并试着引用没有公开的 bot。参数:装着夹具的临时根目录。
import { join } from 'node:path';
import { createBot } from '../../../src/bot.ts';
import { loadDeployment } from '../../../src/deploy.ts';
import { importBotDefinition, locateBotPackage } from '../../../src/extensions.ts';
import { Cormini } from '../../../bots/cormini/persona/persona.ts';

const root = process.argv[2];
const location = locateBotPackage(root, 'bot-extends-cormini', join(root, 'bots', 'bot-extends-cormini'));
const definition = await importBotDefinition(location, { treeHas: () => false });
const loaded = loadDeployment(definition, join(root, 'deployment'), root, location.pkgDir, join(root, 'providers'));
const bot = createBot(loaded, definition);
const refused = await import('cortico/bots/cortiv/index.ts').then(() => null, (err) => err.message);
console.log(JSON.stringify({ id: definition.id, sameClass: definition.Cormini === Cormini, persona: bot.parts.persona.constructor.name, isCormini: bot.parts.persona instanceof Cormini, refused }));
process.exit(0);
