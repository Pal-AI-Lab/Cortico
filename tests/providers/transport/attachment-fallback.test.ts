/**
 * Requests the model service refuses for their images, through both built-in modules against a
 * local fake service that refuses a request by its body.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GenerationError } from '../../../src/core/generation.ts';
import { nullLogger } from '../../../src/core/util.ts';
import { blobLine } from '../../../src/core/blobs.ts';
import type { BlobRef, LLMProviderEntry } from '../../../src/core/types.ts';
import type { ProviderModule } from '../../../src/providers/base.ts';
import { createResponse, type Request } from '../../../src/protocol/open-responses/index.ts';
import { message } from '../../../src/protocol/open-responses/context.ts';
import { isContextOverflow } from '../../../src/providers/transport/errors.ts';
import { AttachmentFallback, attachmentLeftOut } from '../../../src/providers/transport/attachment-fallback.ts';
import COMPAT from '../../../src/providers/openai-responses-compat/index.ts';
import LLAMACPP from '../../../src/providers/llamacpp/index.ts';

const IMAGE = Buffer.from('an image the service will not take');
const IMAGE_DATA = IMAGE.toString('base64');
const picture: BlobRef = { handle: 'log:0123456789abcdef0123.png', mime: 'image/png', name: 'big.png', fallbackText: 'Image' };
const context = [message('user', `look\n${blobLine(picture)}`, { blobs: [picture] })];
const OPENRESTY_413 = '<html><head><title>413 Request Entity Too Large</title></head><body><center>openresty</center></body></html>';

const REPLIES: Record<string, object> = {
  '/responses': { id: 'r1', object: 'response', model: 'm', status: 'completed', created_at: 1, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }] },
  '/chat/completions': { id: 'c1', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
};

let server: Server | null = null;
afterEach(() => { server?.close(); server = null; });

/** A fake service that answers `status` with `error` to the requests `refuse` picks. */
async function service(refuse: (body: string) => boolean, status = 400, error = JSON.stringify({ error: { message: 'unsupported image' } })) {
  const bodies: string[] = [];
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    bodies.push(body);
    if (refuse(body)) return res.writeHead(status, { 'content-type': error.startsWith('<') ? 'text/html' : 'application/json' }).end(error);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(REPLIES[(req.url ?? '').split('?')[0]!] ?? {}));
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
  return { url: `http://127.0.0.1:${(server!.address() as { port: number }).port}`, bodies };
}

const carriesImage = (body: string) => body.includes(IMAGE_DATA);

function client(module: ProviderModule, url: string, patch: Partial<LLMProviderEntry> = {}) {
  const entry: LLMProviderEntry = { kind: module.id, baseUrl: url, multimodal: true, spec: { model: 'm', thinking: false }, ...patch };
  return module.create('x', entry, {
    stateDir: mkdtempSync(join(tmpdir(), 'attachment-fallback-')), secret: () => '', keepThinking: () => true, log: nullLogger(),
    readBlob: (handle: string) => (handle === picture.handle ? IMAGE : null),
  }).client;
}

const ask = (target: ReturnType<typeof client>) => target.respond({ model: 'm', input: [] } as unknown as Request, { context });

describe('a request the model service refuses for its images', () => {
  it.each([0, 1, 2])('uses the %i context handles reported by the failed request', async (count) => {
    const blobs = ['a', 'b', 'c', 'd'].map(handle => ({ ...picture, handle }));
    const context = [message('user', 'pictures', { blobs })];
    const origin = { instance: 'test', module: 'test', model: 'm', compatibilityDomain: 'test' };
    const all = blobs.map(b => b.handle);
    const calls: string[][] = [];
    const target = new AttachmentFallback({
      async respond(req, options) {
        calls.push((options?.context?.[0]?.context.blobs ?? []).map(b => b.handle));
        if (calls.length === 1) {
          const error = new GenerationError('Bad request', [], null, origin, 400);
          error.sentAttachmentHandles = all.slice(0, count);
          throw error;
        }
        return { response: createResponse('response', req), origin, attempts: [] };
      },
    }, { media: { enabled: () => true, read: () => IMAGE }, contextOverflow: () => false, log: nullLogger() });
    const request: Request = { model: 'm', input: [] };
    await target.respond(request, { context });
    await target.respond(request, { context });
    expect(calls).toEqual([all, all.slice(count), count === 1 ? all.slice(1) : all]);
  });

  it('is sent once more without them on both modules, and later requests leave them out: one request each', async () => {
    const { url, bodies } = await service(carriesImage);
    for (const module of [COMPAT, LLAMACPP]) {
      bodies.length = 0;
      const target = client(module, url);
      const first = await ask(target);
      expect(first.attempts.map((a) => a.status), module.id).toEqual([400, 200]);
      expect(bodies.map(carriesImage), module.id).toEqual([true, false]);
      expect(bodies[1], module.id).toContain(attachmentLeftOut(picture.handle));
      await ask(target);
      expect(bodies.map(carriesImage), module.id).toEqual([true, false, false]);
      expect(bodies[2], module.id).toBe(bodies[1]);
    }
  });

  it('puts the left-out line on its own line on Chat, which joins text parts without a separator', async () => {
    const { url, bodies } = await service(carriesImage);
    await ask(client(LLAMACPP, url));
    expect(JSON.parse(bodies[1]!).messages.at(-1).content).toBe(`look\n${blobLine(picture)}\n${attachmentLeftOut(picture.handle)}`);
  });

  it('is sent again without them on a 413, which otherwise counts as a context overflow', async () => {
    const { url, bodies } = await service(carriesImage, 413, OPENRESTY_413);
    const first = await ask(client(COMPAT, url));
    expect(first.attempts.map((a) => a.status)).toEqual([413, 200]);
    expect(bodies.map(carriesImage)).toEqual([true, false]);
  });

  it('keeps both attempts on the error when the request without them is refused too, and sends them next time', async () => {
    const { url, bodies } = await service(() => true, 413, OPENRESTY_413);
    const target = client(COMPAT, url);
    const error = await ask(target).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GenerationError);
    expect((error as GenerationError).attempts.map((a) => a.status)).toEqual([413, 413]);
    expect(isContextOverflow(error as GenerationError)).toBe(true);
    await ask(target).catch(() => {});
    expect(bodies.map(carriesImage)).toEqual([true, false, true, false]);
  });

  it('is not sent again when the refusal is a token overflow: one request', async () => {
    const { url, bodies } = await service(carriesImage, 400, JSON.stringify({ error: { code: 'context_length_exceeded', message: 'too long' } }));
    await expect(ask(client(COMPAT, url))).rejects.toMatchObject({ status: 400 });
    expect(bodies).toHaveLength(1);
  });

  it('is not sent again when the endpoint sends no images: one request', async () => {
    const { url, bodies } = await service(() => true);
    await expect(ask(client(COMPAT, url, { multimodal: false }))).rejects.toMatchObject({ status: 400 });
    expect(bodies).toHaveLength(1);
  });
});
