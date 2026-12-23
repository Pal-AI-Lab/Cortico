/** 一个支持 Cortico Link 的小 World 包,直接写进扩展目录,不经 pnpm。 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const NAME = 'cortico-world-demo';

/** 相当于 `pnpm add`:把这个版本的包放进扩展目录 `dir`。 */
export function place(dir: string, version: string): void {
  const pkgDir = join(dir, 'node_modules', NAME);
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { [NAME]: `^${version}` } }));
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: NAME, version, type: 'module', main: 'index.js', keywords: ['cortico-world'],
    cortico: { kind: 'world', api: 6, link: '1.0', webUiClient: 'webui.js' },
  }));
  writeFileSync(join(pkgDir, 'webui.js'), `// ${version}`);
  writeFileSync(join(pkgDir, 'index.js'), `
    let host;
    const tool = (name, handler) => ({ name, description: '', parameters: {}, tags: ['read'], handler });
    export default {
      id: 'demo', label: '演示', defaults: () => ({ enabled: false, greeting: 'hi' }),
      create: (ctx) => ({
        id: 'demo', envPromptVars: () => null,
        tools: () => [
          tool('demo_who', async () => JSON.stringify({ pid: process.pid, version: '${version}', greeting: ctx.cfg.greeting })),
          tool('demo_status', async () => {
            const { url, headers } = host.coreApi();
            return String((await fetch(url + '/api/status', { headers })).status);
          }),
          tool('demo_crash', async () => { process.exit(3); }),
        ],
        webUi: () => ({ label: '演示', panels: [{ id: 'main', title: 'Main' }], invoke: async () => ({ greeting: ctx.cfg.greeting, dataDir: ctx.dataDir }) }),
        start: async (given) => { host = given; }, stop: async () => {},
      }),
    };`);
}

/** 代替 pnpm:`add` 放进 `version()` 那一版,`remove` 拿掉。 */
export const fakePnpm = (dir: string, version: () => string) => async (args: string[]): Promise<{ code: number; output: string }> => {
  if (args[0] === 'add') place(dir, version());
  if (args[0] === 'remove') {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: {} }));
    rmSync(join(dir, 'node_modules', NAME), { recursive: true, force: true });
  }
  return { code: 0, output: '' };
};
