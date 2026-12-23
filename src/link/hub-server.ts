/**
 * Hub 的本机控制接口:App 的界面和命令行用它装包、配对、看状态。只监听回环地址,每个请求都要带启动时生成的 token;
 * 装包等于在这台机器上运行代码,不能让随便哪个网页调到。扩展那几条的形状和 Core 的 `/api/extensions*` 一样;
 * 配对之后是两台机器合起来的(`hub-extensions.ts`)。
 */
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type Request, type Response } from 'express';
import { LocalizedError, resolveLanguage, type Language } from '../core/language.ts';
import type { ExtensionInstallTarget } from '../web/server.ts';
import { WEBUI_LANGUAGE_HEADER } from '../web/shared/webui-protocol.ts';
import { findCores } from './discovery.ts';
import type { Hub } from './hub.ts';
import { mergedExtensions } from './hub-extensions.ts';
import { linkText } from './strings.ts';

/** `GET /api/hub/find` 听多久广播。 */
const FIND_MS = 3000;

export interface HubServer {
  port: number;
  token: string;
  close(): Promise<void>;
}

const field = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function targetOf(body: { name?: unknown; version?: unknown; path?: unknown } | undefined, language: Language): ExtensionInstallTarget {
  const path = field(body?.path);
  if (path) return { path };
  const name = field(body?.name);
  if (!name) throw new LocalizedError(() => linkText(language).missingTarget, 400);
  const version = field(body?.version);
  return { name, ...(version ? { version } : {}) };
}

export async function serveHub(hub: Hub, port = 0): Promise<HubServer> {
  const token = randomBytes(24).toString('base64url');
  const app = express();
  app.disable('x-powered-by');
  const languageOf = (req: Request): Language => resolveLanguage(field(req.headers[WEBUI_LANGUAGE_HEADER]) || hub.options.language);
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Headers', `authorization, content-type, ${WEBUI_LANGUAGE_HEADER}`);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
      res.status(204).end();
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) { res.status(401).json({ error: linkText(languageOf(req)).badToken }); return; }
    next();
  });
  app.use(express.json());

  const route = (work: (req: Request, language: Language, res: Response) => unknown) => (req: Request, res: Response): void => {
    const language = languageOf(req);
    void (async () => work(req, language, res))().then(
      (out) => { if (!res.headersSent) res.json(out ?? { ok: true }); },
      (err: unknown) => {
        const error = err instanceof LocalizedError ? err.describe(language) : err instanceof Error ? err.message : String(err);
        hub.log.warn('控制接口的请求失败', { path: req.path, error });
        if (!res.headersSent) res.status(err instanceof LocalizedError ? err.status : 400).json({ error });
      },
    );
  };
  const { extensions } = hub;
  app.get('/api/hub', route(() => hub.state()));
  app.get('/api/hub/find', route(async () => ({ cores: await findCores(FIND_MS) })));
  app.post('/api/hub/pair', route((req, language) => {
    const { address, code } = (req.body ?? {}) as { address?: unknown; code?: unknown };
    return hub.pair(field(address), field(code), language);
  }));
  app.post('/api/hub/forget', route(() => hub.forget()));
  const merged = mergedExtensions(hub, route, targetOf);
  app.use((req, res, next) => { if (hub.state().target) merged(req, res, next); else next(); });
  app.get('/api/extensions', route((_req, language) => extensions.list(language)));
  app.get('/api/extensions/updates', route((_req, language) => extensions.updates(language)));
  app.get('/api/extensions/icon', route((req, _language, res) => {
    const icon = extensions.icon(field(req.query.name));
    if (!icon) { res.status(404).end(); return; }
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.type(icon.type).sendFile(icon.file);
  }));
  app.post('/api/extensions/check', route((req, language) => {
    const { target, kind } = (req.body ?? {}) as { target?: Record<string, unknown>; kind?: 'world' };
    return extensions.check(targetOf(target, language), kind, language);
  }));
  app.post('/api/extensions/install', route(async (req, language) => {
    const { output, restartRequired } = await extensions.install(targetOf(req.body as Record<string, unknown>, language), language);
    return { ok: true, result: output, restartRequired };
  }));
  app.post('/api/extensions/uninstall', route(async (req, language) => ({
    ok: true, result: await extensions.uninstall(field((req.body as { name?: unknown } | undefined)?.name), language), restartRequired: false,
  })));

  const server: Server = createServer(app);
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', done);
  });
  return {
    port: (server.address() as AddressInfo).port, token,
    close: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); }),
  };
}
