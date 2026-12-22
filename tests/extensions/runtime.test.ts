/**
 * 扩展导入 cortico/ 路径时必须解析到框架源码；子进程内验证它与直接导入的模块实例一致。
 * 扩展包里的文件 import 内建实现时照常加载并给出 warning,不在扩展包里的文件没有。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExtensionManager, loadExtensions } from '../../src/extensions.ts';
import { RESOLVER_URL, childExecArgv } from '../../src/extensions/runtime.ts';
import { isBuiltinImplementation } from '../../src/extensions/builtin-imports.ts';
import { nowIso } from '../../src/core/util.ts';
import { installFixture } from '../fixtures/extensions/install.ts';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'extension-runtime-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('cortico/* 解析', () => {
  it('装载器 import 扩展时 cortico/core/util.ts 解析得到,拿到的是能用的框架导出', async () => {
    installFixture(root, 'world-imports-framework');
    const set = await loadExtensions(root);
    expect(set.records[0]).toMatchObject({ loaded: true, worldId: 'imports-framework' });
    const borrowed = (set.worlds[0] as unknown as { nowIso: typeof nowIso }).nowIso;
    expect(borrowed('UTC')).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('子进程里也解析得到,且与直接 import 是同一个实例', () => {
    // Vite 与 Node 的模块图不同，在独立 Node 子进程中比较模块身份。
    // 不一致时测试进程返回退出码 2。
    const fixture = join(repoRoot, 'tests/fixtures/extensions/child-import.mjs');
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--import', RESOLVER_URL, fixture], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(child.stderr).toBe('');
    expect(child.status).toBe(0);
    expect(child.stdout.trim()).toBe('function');
  });

  it('bot 包经 cortico/bots/cormini/ 继承 Cormini,拿到的是框架那一份;别的仓内 bot 引用不到', () => {
    installFixture(root, 'bot-extends-cormini');
    const script = join(repoRoot, 'tests/fixtures/extensions/child-public-bot.mjs');
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--import', RESOLVER_URL, script, root], { cwd: repoRoot, encoding: 'utf8' });
    expect(child.stderr).toBe('');
    expect(JSON.parse(child.stdout)).toEqual({
      id: 'derived', sameClass: true, persona: 'Derived', isCormini: true,
      refused: 'cortico/bots/cortiv/index.ts 不能引用:bots/ 下只有 cortico/bots/cormini/ 对扩展公开',
    });
  });

  it('childExecArgv:父进程的加载器照抄,末尾挂上解析器本身', () => {
    const argv = childExecArgv();
    expect(argv.slice(-2)).toEqual(['--import', RESOLVER_URL]);
    expect(argv.length).toBeGreaterThanOrEqual(4);
  });
});

describe('扩展 import 内建实现', () => {
  it('名单是内建 World 与内建 provider 模块的目录,providers 的公共部分不在内', () => {
    const builtin = ['worlds/qq/world.ts', 'worlds/console/webui/client.ts', 'providers/llamacpp/index.ts', 'providers/openai-responses-compat/native.ts'];
    const open = ['world.ts', 'worlds/index.ts', 'providers/base.ts', 'providers/transport/responses.ts', 'providers/webui/config.ts'];
    expect(builtin.filter((path) => !isBuiltinImplementation(path))).toEqual([]);
    expect(open.filter(isBuiltinImplementation)).toEqual([]);
  });

  it('扩展照常加载,扩展列表的 warning 写明文件与路径,同一处只有一条;别的扩展没有', async () => {
    installFixture(root, 'world-imports-builtin');
    installFixture(root, 'world-ok');
    const booted = await loadExtensions(root);
    expect(booted.records.map((record) => [record.loaded, record.reason?.('zh')])).toEqual([[true, undefined], [true, undefined]]);
    const [importing, other] = new ExtensionManager(root, booted).list('zh').extensions;
    expect(importing.warnings).toHaveLength(1);
    expect(importing.warnings?.[0]).toContain('index.js 引用了 cortico/worlds/bilibili/protobuf.ts');
    expect(other.warnings).toBeUndefined();
  });

  it('子进程里没有装载器时写到 stderr;不在扩展包里的文件不写', () => {
    const run = (file: string) => spawnSync(process.execPath, ['--import', 'tsx', '--import', RESOLVER_URL, file], { cwd: repoRoot, encoding: 'utf8' });
    const host = run(join(repoRoot, 'tests/fixtures/extensions/host-import.mjs'));
    expect(host.stderr).toBe('');
    expect(host.stdout.trim()).toBe('console');
    const extension = run(join(repoRoot, 'tests/fixtures/extensions/world-imports-builtin/index.js'));
    expect(extension.status).toBe(0);
    expect(extension.stderr.trim()).toBe('cortico-fixture-imports-builtin: index.js imports cortico/worlds/bilibili/protobuf.ts, a file of a built-in World or provider');
  });
});
