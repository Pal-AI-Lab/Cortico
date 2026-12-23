/**
 * 配对码与配对过的设备。配对码只在内存里:6 位数字,10 分钟有效,用一次作废,输错 `CODE_ATTEMPTS` 次也作废;
 * 输错之后 1 秒内不再受理。设备的 token 只存哈希。
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, renameSync } from 'node:fs';
import type { Logger } from '../core/types.ts';
import { readTextFile } from '../core/util.ts';
import { writeSecretFile } from '../config-file.ts';

const CODE_TTL_MS = 10 * 60_000;
/** 一百万种里猜中的机会不超过二十万分之一。 */
const CODE_ATTEMPTS = 5;
const WRONG_CODE_WAIT_MS = 1000;

/** 一台配对过的设备上的 App。 */
export interface LinkHub {
  id: string;
  app: { id: string; name: string; version: string };
  /** 设备自报的名字。 */
  device: string;
  pairedAt: string;
}

interface StoredHub extends LinkHub { tokenHash: string }

export type PairFailure = 'code' | 'wait';

/** 有 token 的一方和存着它哈希的一方算得出同一个值,别人算不出。 */
export const proofOf = (tokenHash: string, nonce: string): string => createHmac('sha256', tokenHash).update(nonce).digest('hex');

export const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');
const sameHash = (a: string, b: string): boolean => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

export class Pairing {
  private code: { value: string; expiresAtMs: number; attemptsLeft: number } | null = null;
  private waitUntilMs = 0;
  private stored: StoredHub[];

  constructor(private readonly file: string, log: Logger) {
    this.stored = [];
    if (!existsSync(file)) return;
    try {
      this.stored = (JSON.parse(readTextFile(file)) as { hubs: StoredHub[] }).hubs;
    } catch (err) {
      renameSync(file, `${file}.broken`);
      log.error('配对记录读不出,已改名放在旁边;设备要重新配对', { file, err });
    }
  }

  /** 生成一个新的配对码,旧的随之作废。 */
  createCode(): { code: string; expiresAt: string } {
    const expiresAtMs = Date.now() + CODE_TTL_MS;
    this.code = { value: String(randomInt(1_000_000)).padStart(6, '0'), expiresAtMs, attemptsLeft: CODE_ATTEMPTS };
    return { code: this.code.value, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  cancelCode(): void { this.code = null; }

  get open(): boolean { return this.code !== null && Date.now() < this.code.expiresAtMs; }

  redeem(code: string, app: LinkHub['app'], device: string): { token: string; hub: LinkHub } | { failed: PairFailure } {
    const now = Date.now();
    if (now < this.waitUntilMs) return { failed: 'wait' };
    if (!this.code || now >= this.code.expiresAtMs) return { failed: 'code' };
    if (!sameHash(hashOf(code), hashOf(this.code.value))) {
      this.waitUntilMs = now + WRONG_CODE_WAIT_MS;
      if (--this.code.attemptsLeft === 0) this.code = null;
      return { failed: 'code' };
    }
    this.code = null;
    const token = randomBytes(32).toString('base64url');
    const hub: LinkHub = { id: randomBytes(8).toString('hex'), app, device, pairedAt: new Date(now).toISOString() };
    this.save([...this.stored, { ...hub, tokenHash: hashOf(token) }]);
    return { token, hub };
  }

  authorize(token: string): LinkHub | null {
    const hash = hashOf(token);
    const found = this.stored.find((hub) => sameHash(hub.tokenHash, hash));
    return found ? publicHub(found) : null;
  }

  prove(hubId: string, nonce: string): string | null {
    const hub = this.stored.find(({ id }) => id === hubId);
    return hub ? proofOf(hub.tokenHash, nonce) : null;
  }

  hubs(): LinkHub[] { return this.stored.map(publicHub); }

  /** 移除一台设备;它的 token 随之失效。没有这一台时为 false。 */
  remove(id: string): boolean {
    const rest = this.stored.filter((hub) => hub.id !== id);
    if (rest.length === this.stored.length) return false;
    this.save(rest);
    return true;
  }

  private save(hubs: StoredHub[]): void {
    writeSecretFile(this.file, `${JSON.stringify({ hubs }, null, 2)}\n`);
    this.stored = hubs;
  }
}

function publicHub({ tokenHash: _tokenHash, ...hub }: StoredHub): LinkHub { return hub; }
