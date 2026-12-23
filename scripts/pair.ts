/**
 * `pnpm pair [部署名]`:让正在运行的 Core 生成一个配对码,打在终端里。给没有屏幕的机器用;有 WebUI 时在「其他设备」页上做同样的事。
 * 「允许其他设备连接」关着时顺手打开。
 */
import { join, resolve } from 'node:path';
import { WEB_PASSWORD_SECRET } from '../src/bot.ts';
import { readJsonObject } from '../src/config-file.ts';
import { runningInstance } from '../src/core/instance-lock.ts';
import { secretReader } from '../src/core/secrets.ts';
import { listBots } from '../src/deploy.ts';
import { deploymentDir } from '../src/paths.ts';

/** 数据目录的缺省与 `src/core/config.ts` 的 `paths.data` 相同。 */
function dataDirOf(name: string): string {
  const dir = deploymentDir(name);
  const { paths } = readJsonObject(join(dir, 'config.json')) as { paths?: { data?: string } };
  return resolve(dir, paths?.data ?? 'data');
}

async function main(): Promise<void> {
  const asked = process.argv[2];
  const names = asked ? [asked] : listBots();
  const running = names.flatMap((name) => {
    const url = runningInstance(dataDirOf(name))?.url;
    return url ? [{ name, url }] : [];
  });
  if (!running.length) throw new Error(asked ? `部署「${asked}」没有在运行。` : '没有正在运行的部署。先启动 Cortico,再运行这条命令。');
  if (running.length > 1) throw new Error(`有几份部署在运行,指定一个:${running.map(({ name }) => `pnpm pair ${name}`).join(' / ')}`);
  const [{ name, url }] = running as [{ name: string; url: string }];

  const post = async (path: string, body: unknown, cookie = ''): Promise<Response> => {
    const res = await fetch(new URL(path, url), { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error((await res.json().catch(() => null) as { error?: string } | null)?.error ?? `${res.status} ${res.statusText}`);
    return res;
  };
  const password = secretReader(resolve(deploymentDir(name), '.env'))(WEB_PASSWORD_SECRET);
  const cookie = password ? (await post('/api/auth/login', { password })).headers.get('set-cookie')?.split(';')[0] ?? '' : '';
  await post('/api/link/settings', { enabled: true }, cookie);
  const { code, addresses } = await (await post('/api/link/code', {}, cookie)).json() as { code: string; addresses: string[] };
  console.log(`\n  配对码   ${code}(10 分钟内有效,用一次作废)`);
  for (const address of addresses) console.log(`  地址     ${address}`);
  if (!addresses.length) console.log('  地址     这台机器没有局域网地址，填反向代理或 Tailscale 的');
  console.log(`\n  在另一台机器上:pnpm hub pair ${addresses[0] ?? '<地址>'} ${code}\n`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
