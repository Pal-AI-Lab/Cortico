/**
 * 连着别处的 Core 时,控制接口上的 `/api/extensions*`:两台机器上的扩展合成一份。支持 Cortico Link 的装在这台机器上,
 * 其余的装到 Core 那台;已经装着的,在哪台就对哪台做。这里没列的路由原样转给 Core。
 */
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { LocalizedError, type Language } from '../core/language.ts';
import type { ExtensionInfo, ExtensionInstallTarget, ExtensionPackageDetail, ExtensionPlace, ExtensionSearchHit, ExtensionUpdateResult } from '../web/server.ts';
import { WEBUI_LANGUAGE_HEADER } from '../web/shared/webui-protocol.ts';
import type { Hub } from './hub.ts';
import { linkText } from './strings.ts';

type Route = (work: (req: Request, language: Language, res: Response) => unknown) => RequestHandler;
type TargetOf = (body: Record<string, unknown> | undefined, language: Language) => ExtensionInstallTarget;

interface ExtensionList { dir: string; platform: string; extensions: ExtensionInfo[] }
interface Checked { name: string; version: string; kind: string; linked: boolean; os?: string[]; risk?: unknown }

const PASSED_HEADERS = ['content-type', 'cache-control', 'content-security-policy', 'x-content-type-options'];

function runsOn(os: readonly string[] | undefined, platform: string): boolean {
  if (!os?.length || os.includes('any')) return true;
  if (os.includes(`!${platform}`)) return false;
  const listed = os.filter((name) => !name.startsWith('!'));
  return !listed.length || listed.includes(platform);
}

/** `next('router')` 交回控制接口自己的那条路由。 */
export function mergedExtensions(hub: Hub, route: Route, targetOf: TargetOf): Router {
  const app = Router();
  const { extensions } = hub;
  const own = (language: Language): ExtensionInfo[] => extensions.list(language).extensions.filter((item) => item.state !== 'removed');
  const isOwn = (name: string): boolean => own('zh').some((item) => item.name === name);

  const ask = async <T>(language: Language, path: string, body?: unknown): Promise<T> => {
    const res = await hub.fetchCore(path, {
      headers: { [WEBUI_LANGUAGE_HEADER]: language, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
    const data = await res.json().catch(() => ({})) as T & { error?: string };
    if (!res.ok) throw new LocalizedError(() => data.error ?? `HTTP ${res.status}`, res.status);
    return data;
  };

  const list = async (language: Language): Promise<ExtensionList> => {
    const [theirs, { worlds }] = await Promise.all([
      ask<ExtensionList>(language, '/api/extensions'),
      ask<{ worlds: Array<{ id: string; status: string; label?: string; visible?: boolean }> }>(language, '/api/worlds'),
    ]);
    const mine = own(language).map((item): ExtensionInfo => {
      const world = worlds.find(({ id }) => id === item.worldId);
      return {
        ...item, place: 'hub', enabled: world?.status === 'active', ...(world?.label ? { label: world.label } : {}),
        ...(world?.status === 'active' && world.visible === false ? { hidden: true } : {}),
      };
    });
    const names = new Set(mine.map(({ name }) => name));
    return {
      dir: theirs.dir,
      // 两台的系统不同时,一个包能不能装要看它装到哪台,由 check 判断
      platform: theirs.platform === process.platform ? theirs.platform : '',
      extensions: [...mine, ...theirs.extensions.filter(({ name }) => !names.has(name)).map((item): ExtensionInfo => ({ ...item, place: 'core' }))],
    };
  };

  const check = async (target: ExtensionInstallTarget, kind: ExtensionInfo['kind'], language: Language): Promise<Checked & { place: ExtensionPlace }> => {
    if ('path' in target) return { ...await extensions.check(target, kind, language), place: 'hub' };
    const checked = await ask<Checked>(language, '/api/extensions/check', { target, ...(kind ? { kind } : {}) });
    const { extensions: installed, platform } = await ask<ExtensionList>(language, '/api/extensions');
    const onCore = installed.some((item) => item.name === checked.name && item.state !== 'removed');
    const place: ExtensionPlace = isOwn(checked.name) || (checked.linked && !onCore) ? 'hub' : 'core';
    if (place === 'core' && !runsOn(checked.os, platform)) throw new LocalizedError((l) => linkText(l).coreCannotRun(checked.name, platform, checked.linked), 400);
    if (place === 'hub' && !runsOn(checked.os, process.platform)) throw new LocalizedError((l) => linkText(l).hubCannotRun(checked.name, process.platform), 400);
    return { ...checked, place };
  };

  app.get('/api/extensions', route((_req, language) => list(language)));
  app.get('/api/extensions/updates', route(async (_req, language) => {
    const [mine, theirs] = await Promise.all([extensions.updates(language), ask<ExtensionUpdateResult>(language, '/api/extensions/updates')]);
    const rest = <T extends { name: string }>(items: T[]): T[] => items.filter(({ name }) => !isOwn(name));
    return { updates: [...mine.updates, ...rest(theirs.updates)], errors: [...mine.errors, ...rest(theirs.errors)] };
  }));
  app.get('/api/extensions/search', route(async (req, language) => {
    const found = await ask<{ hits: ExtensionSearchHit[] }>(language, req.originalUrl);
    return { ...found, hits: found.hits.map((hit) => (isOwn(hit.name) ? { ...hit, installed: true } : hit)) };
  }));
  app.get('/api/extensions/package', route(async (req, language) => {
    const detail = await ask<ExtensionPackageDetail>(language, req.originalUrl);
    const mine = own(language).find(({ name }) => name === detail.name);
    return mine ? { ...detail, installed: true, installedSpec: mine.spec } : detail;
  }));
  app.post('/api/extensions/check', route((req, language) => {
    const { target, kind } = (req.body ?? {}) as { target?: Record<string, unknown>; kind?: ExtensionInfo['kind'] };
    return check(targetOf(target, language), kind, language);
  }));
  app.post('/api/extensions/install', route(async (req, language) => {
    const target = targetOf(req.body as Record<string, unknown>, language);
    if ((await check(target, undefined, language)).place === 'core') {
      const done = await ask<{ result: string; restartRequired: boolean }>(language, '/api/extensions/install', target);
      return { ...done, result: `${linkText(language).installedOnCore(hub.state().target!.core.name)}\n${done.result}` };
    }
    const { output, restartRequired } = await extensions.install(target, language);
    return { ok: true, result: output, restartRequired };
  }));
  const ownFirst = (nameOf: (req: Request) => unknown): RequestHandler => (req, _res, next) => { next(isOwn(String(nameOf(req) ?? '').trim()) ? 'router' : undefined); };
  app.post('/api/extensions/uninstall', ownFirst((req) => (req.body as { name?: unknown } | undefined)?.name));
  app.get('/api/extensions/icon', ownFirst((req) => req.query.name));

  app.use('/api/extensions', route(async (req, language, res) => {
    // 界面关掉或换页时,Core 那边的请求一起收掉
    const gone = new AbortController();
    res.once('close', () => gone.abort());
    const back = await hub.fetchCore(req.originalUrl, {
      method: req.method, signal: gone.signal,
      headers: { [WEBUI_LANGUAGE_HEADER]: language, ...(req.method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      ...(req.method === 'POST' ? { body: JSON.stringify(req.body ?? {}) } : {}),
    });
    res.status(back.status);
    for (const name of PASSED_HEADERS) {
      const value = back.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    if (!back.body) { res.end(); return; }
    await new Promise<void>((done, fail) => {
      const body = Readable.fromWeb(back.body as ReadableStream);
      body.once('error', fail);
      res.once('close', done);
      body.pipe(res);
    });
  }));
  return app;
}
