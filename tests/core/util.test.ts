/**
 * 手写的文本文件按 BOM 解码:Windows 的 shell 重定向写出的是 UTF-16 LE 或带 BOM 的 UTF-8,
 * 两者按 UTF-8 读都读不出原文。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { nowIso, parseTimeIn, readTextFile, Runlog } from '../../src/core/util.ts';
import type { LogRecord } from '../../src/core/types.ts';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cortico-text-file-'));
  dirs.push(dir);
  return dir;
}

/** PowerShell 5.1 的 `>` 写出的字节:UTF-16 LE,带 BOM。 */
function writeUtf16le(file: string, text: string): void {
  writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
}

/** `Out-File -Encoding utf8` 写出的字节:UTF-8,带 BOM。 */
function writeUtf8Bom(file: string, text: string): void {
  writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]));
}

describe('readTextFile', () => {
  it('UTF-8 无 BOM 原样读出', () => {
    const file = join(tempDir(), 'a.txt');
    writeFileSync(file, '你好 hello\n', 'utf8');
    expect(readTextFile(file)).toBe('你好 hello\n');
  });

  it('UTF-16 LE 按 UTF-16 解码,BOM 不进返回值', () => {
    const file = join(tempDir(), 'b.txt');
    writeUtf16le(file, '你好 hello\n');
    expect(readTextFile(file)).toBe('你好 hello\n');
  });

  it('UTF-8 BOM 不进返回值', () => {
    const file = join(tempDir(), 'c.txt');
    writeUtf8Bom(file, '{ "bot": "cormini" }');
    expect(readTextFile(file)).toBe('{ "bot": "cormini" }');
  });

  it('仓里读文本文件都走 readTextFile,只有 Core 按字节偏移截断或分段读的两份追加日志例外', () => {
    const repo = join(import.meta.dirname, '../..');
    const offenders: string[] = [];
    for (const top of ['src', 'bin', 'bots', 'scripts', 'templates']) {
      for (const rel of readdirSync(join(repo, top), { recursive: true }) as string[]) {
        const path = `${top}/${rel.split(sep).join('/')}`;
        if (!/\.(ts|tsx|mjs)$/.test(path) || /(^|\/)(node_modules|tests)\//.test(path) || path.endsWith('.test.ts')) continue;
        if (/readFile(Sync)?\([^;]*?['"]utf-?8['"]/.test(readFileSync(join(repo, path), 'utf8'))) offenders.push(path);
      }
    }
    expect(offenders.sort()).toEqual(['src/core/event-store.ts', 'src/protocol/open-responses/context-log.ts']);
  });
});

describe('nowIso / parseTimeIn', () => {
  const processTz = process.env.TZ;
  afterEach(() => {
    if (processTz === undefined) delete process.env.TZ;
    else process.env.TZ = processTz;
  });

  it('偏移与进程所在时区无关,夏令时切换前后也对', () => {
    // 进程处在有夏令时的时区时,UTC 墙钟落进它跳过或重复的那一小时
    process.env.TZ = 'America/Chicago';
    expect(nowIso('Asia/Shanghai', new Date('2026-03-08T02:30:00Z'))).toBe('2026-03-08T10:30:00.000+08:00');
    expect(nowIso('America/Chicago', new Date('2026-03-08T07:30:00Z'))).toBe('2026-03-08T01:30:00.000-06:00');
    expect(nowIso('America/Chicago', new Date('2026-11-01T06:30:00Z'))).toBe('2026-11-01T01:30:00.000-05:00');
  });

  it('不带偏移的时刻按给定时区的墙钟读', () => {
    expect(parseTimeIn('Asia/Shanghai', '2026-07-16T12:10')).toBe(Date.parse('2026-07-16T12:10:00+08:00'));
    expect(parseTimeIn('America/Chicago', '2026-03-08T03:30')).toBe(Date.parse('2026-03-08T03:30:00-05:00'));
    expect(parseTimeIn('Asia/Shanghai', '2026-07-16T12:10:00Z')).toBe(Date.parse('2026-07-16T12:10:00Z'));
    expect(parseTimeIn('Asia/Shanghai', 'yesterday')).toBeNaN();
  });
});

describe('Runlog 折叠', () => {
  it('同一 area 同一 msg 的 warn 按错误文本分组:文本不同各写一条,相同的折进第一条', () => {
    const runlog = new Runlog(null, { stdout: false });
    const written: LogRecord[] = [];
    runlog.onWrite((record) => written.push(record));
    const log = runlog.logger('provider');
    log.warn('attempt failed; retrying', { ordinal: 1, err: 'upstream 550' });
    log.warn('attempt failed; retrying', { ordinal: 2, err: 'fetch failed (ECONNRESET: read ECONNRESET)' });
    log.warn('attempt failed; retrying', { ordinal: 3, err: 'upstream 550' });
    log.warn('attempt failed; retrying', new Error('socket hang up'));
    expect(written.map((record) => (record.data as { ordinal?: number } | undefined)?.ordinal ?? record.err?.message))
      .toEqual([1, 2, 'socket hang up']);
  });
});
