/** Append-only usage ledger. Failed writes remain queued and are reported to the operator. */
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { UsageRecord } from './types.ts';

/** The ledger is read in chunks so its size is not bounded by V8's maximum string length. */
const READ_CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * Lines split at the newline byte, which never occurs inside a UTF-8 multibyte sequence.
 * A null follows each chunk; an asynchronous reader yields the event loop there.
 */
function* fileLines(file: string): Generator<string | null> {
  const fd = openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(READ_CHUNK_BYTES);
    let rest = Buffer.alloc(0);
    for (let n = readSync(fd, chunk); n > 0; n = readSync(fd, chunk)) {
      const buf = rest.length ? Buffer.concat([rest, chunk.subarray(0, n)]) : chunk.subarray(0, n);
      let start = 0;
      for (let end = buf.indexOf(10); end !== -1; end = buf.indexOf(10, start)) {
        yield buf.toString('utf8', start, end);
        start = end + 1;
      }
      rest = Buffer.from(buf.subarray(start));
      yield null;
    }
    if (rest.length) yield rest.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export class UsageLog {
  private pending: UsageRecord[] = [];
  private error: string | null = null;
  private reconcile = false;
  /** Records on disk as of the last complete scan plus the appends since; null until a scan completes. */
  private diskCount: number | null = null;
  private counting: Promise<void> | null = null;
  /** Incremented by clear(); a scan that began before it does not set diskCount. */
  private cleared = 0;
  /**
   * The records readRange last returned plus every append since, whatever its ts; `loaded` settles
   * when the disk scan that fills it ends. An append at or past untilMs releases it.
   */
  private recent: { sinceMs: number; untilMs: number; records: UsageRecord[]; ids: Set<string | undefined>; loaded: Promise<void> } | null = null;
  constructor(private readonly file: string, private readonly report: (message: string) => void = console.error) {}

  append(rec: UsageRecord): void {
    const record: UsageRecord = structuredClone({ ...rec, version: 2, recordId: rec.recordId ?? rec.attempt?.id ?? crypto.randomUUID() });
    this.pending.push(record);
    if (this.recent && Date.parse(record.ts) >= this.recent.untilMs) this.recent = null;
    else if (this.recent && !this.recent.ids.has(record.recordId)) {
      this.recent.ids.add(record.recordId);
      this.recent.records.push(record);
    }
    this.flush();
  }

  flush(): void {
    if (!this.pending.length) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      if (this.reconcile) {
        const ids = new Set([...this.diskRecords()].map(record => record?.recordId ?? record?.attempt?.id));
        this.pending = this.pending.filter(record => !ids.has(record.recordId));
        this.reconcile = false;
      }
      while (this.pending.length) {
        // A newline isolates a prior torn append; damaged lines remain available for inspection.
        appendFileSync(this.file, '\n' + JSON.stringify(this.pending[0]) + '\n', 'utf8');
        this.pending.shift();
        if (this.diskCount !== null) this.diskCount++;
      }
      this.error = null;
    } catch (error) { this.reconcile = true; this.diskCount = null; this.note(error); }
  }

  status(): { pending: number; error: string | null } { return { pending: this.pending.length, error: this.error }; }

  private note(error: unknown): void {
    const message = `Usage ledger ${this.file}: ${String(error)}`;
    if (message !== this.error) this.report(message);
    this.error = message;
  }

  /** Valid records on disk, deduplicated by id; a null follows each chunk read. */
  private *diskRecords(): Generator<UsageRecord | null> {
    if (!existsSync(this.file)) return;
    const seen = new Set<string>();
    let damaged = 0;
    for (const line of fileLines(this.file)) {
      if (line === null) { yield null; continue; }
      if (!line.trim()) continue;
      let record: UsageRecord;
      try { record = JSON.parse(line) as UsageRecord; } catch { damaged++; continue; }
      if (!record || record.version !== 2 || typeof record.ts !== 'string') { damaged++; continue; }
      const id = record.recordId ?? record.attempt?.id;
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      yield record;
    }
    if (damaged) this.note(`${damaged} damaged ledger lines retained on disk`);
  }

  /**
   * Reads the ledger one chunk per event-loop turn. Appends are synchronous, so the file holds
   * only whole lines at every turn and the scan ends having read every record then on disk.
   * Resolves false when the file could not be read.
   */
  private async scan(each: (record: UsageRecord) => void = () => {}): Promise<boolean> {
    const cleared = this.cleared;
    let count = 0;
    try {
      for (const record of this.diskRecords()) {
        if (record === null) await new Promise<void>(resolve => setImmediate(resolve));
        else { each(record); count++; }
      }
      if (cleared === this.cleared) this.diskCount = count;
      return true;
    } catch (error) { this.note(error); return false; }
  }

  /** Records on disk and still pending; with `keep`, only those it accepts are held. */
  async readAll(keep: (record: UsageRecord) => boolean = () => true): Promise<UsageRecord[]> {
    const records: UsageRecord[] = [];
    if (!await this.scan(record => { if (keep(record)) records.push(record); })) records.length = 0;
    if (!this.pending.length) return records;
    const ids = new Set(records.map(record => record.recordId ?? record.attempt?.id));
    return [...records, ...this.pending.filter(record => keep(record) && !ids.has(record.recordId))];
  }

  /**
   * Every record on disk or still pending whose ts is at or after sinceMs or unreadable. Records
   * past untilMs are included, and so is a record appended after the scan with a ts before sinceMs;
   * the caller filters again. The first call scans the ledger once. Later calls with the same or a
   * later sinceMs answer from memory, and a later sinceMs releases the records before it. A call
   * with an earlier sinceMs, or after an append at or past the last call's untilMs, scans again.
   * A record's ts is when its model call started and it is appended when the call ends, so the
   * file is not in ts order and the scan reads all of it.
   */
  async readRange({ sinceMs, untilMs }: { sinceMs: number; untilMs: number }): Promise<UsageRecord[]> {
    const since = (record: UsageRecord): boolean => !(Date.parse(record.ts) < sinceMs);
    let recent = this.recent;
    if (!recent || sinceMs < recent.sinceMs) {
      const held: NonNullable<UsageLog['recent']> = recent = this.recent = { sinceMs, untilMs, records: [], ids: new Set(), loaded: Promise.resolve() };
      const disk: UsageRecord[] = [];
      held.loaded = this.scan(record => { if (since(record)) disk.push(record); }).then(read => {
        if (!read) {
          if (this.recent === held) this.recent = null;
          disk.length = 0;
        }
        const ids = new Set(disk.map(record => record.recordId ?? record.attempt?.id));
        // held.records holds the appends made during the scan; the scan may have read them too.
        for (const record of [...this.pending.filter(since), ...held.records]) {
          if (ids.has(record.recordId)) continue;
          ids.add(record.recordId);
          disk.push(record);
        }
        held.records = disk;
        held.ids = ids;
      });
    }
    await recent.loaded;
    if (sinceMs > recent.sinceMs) {
      recent.records = recent.records.filter(since);
      recent.ids = new Set(recent.records.map(record => record.recordId ?? record.attempt?.id));
      recent.sinceMs = sinceMs;
    }
    recent.untilMs = untilMs;
    return [...recent.records];
  }

  /** Null until the first scan completes; asking starts that scan. */
  count(): number | null {
    if (this.diskCount !== null) return this.diskCount + this.pending.length;
    this.counting ??= this.scan().then(() => { this.counting = null; });
    return null;
  }

  async clear(): Promise<number> {
    const count = (await this.readAll()).length;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, '', 'utf8');
    this.pending = [];
    this.recent = null;
    this.error = null;
    this.cleared++;
    this.diskCount = 0;
    return count;
  }
}
