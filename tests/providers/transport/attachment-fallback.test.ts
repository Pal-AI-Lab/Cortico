/**
 * Requests the model service refuses for their images, through both built-in modules against a
 * local fake service that refuses a request by its body.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GenerationError, type GenerateOptions, type Generation } from '../../../src/core/generation.ts';
import { nullLogger } from '../../../src/core/util.ts';
import { blobLine } from '../../../src/core/blobs.ts';
import type { BlobRef, LLMProviderEntry } from '../../../src/core/types.ts';
import { BaseProvider, type ProviderModule } from '../../../src/providers/base.ts';
import type { Request, StreamEvent } from '../../../src/protocol/open-responses/index.ts';
import { message } from '../../../src/protocol/open-responses/context.ts';
import { isContextOverflow } from '../../../src/providers/transport/errors.ts';
import { AttachmentFallback, attachmentLeftOut, type AttachmentFallbackOptions } from '../../../src/providers/transport/attachment-fallback.ts';
import COMPAT from '../../../src/providers/openai-responses-compat/index.ts';
import { ResponsesProvider } from '../../../src/providers/openai-responses-compat/native.ts';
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
afterEach(() => {
  server?.close();
  server = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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

  const media = { enabled: () => true, read: (handle: string) => (handle === picture.handle ? IMAGE : null) };
  const okResponse = () => new Response(JSON.stringify(REPLIES['/responses']), { status: 200, headers: { 'content-type': 'application/json' } });
  const fallbackClient = (
    url: string,
    extra: Partial<Pick<AttachmentFallbackOptions, 'shouldRetryWithoutAttachments'>> = {},
  ) => new AttachmentFallback(new ResponsesProvider({ baseUrl: url, media, log: nullLogger() }), {
    media, contextOverflow: isContextOverflow, log: nullLogger(), ...extra,
  });
  const networkError = (code: string, detail: string) =>
    new TypeError('fetch failed', { cause: Object.assign(new Error(detail), { code }) });

  it('retries without attachments when shouldRetryWithoutAttachments matches and remembers those handles', async () => {
    vi.useFakeTimers();
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      const body = String(init?.body ?? '');
      bodies.push(body);
      return carriesImage(body) ? new Response('rejected', { status: 550 }) : okResponse();
    });
    const target = fallbackClient('https://fixture.test', { shouldRetryWithoutAttachments: (error) => error.status === 550 });
    const firstPromise = ask(target);
    await vi.advanceTimersByTimeAsync(15_000);
    const first = await firstPromise;
    expect(first.attempts.map((a) => a.status)).toEqual([550, 550, 550, 550, 200]);
    expect(bodies.map(carriesImage)).toEqual([true, true, true, true, false]);
    expect(bodies[4]).toContain(attachmentLeftOut(picture.handle));

    await ask(target);
    expect(bodies.map(carriesImage)).toEqual([true, true, true, true, false, false]);
    expect(bodies[5]).toBe(bodies[4]);
  });

  it('keeps both attempts and remembers nothing when a shouldRetryWithoutAttachments retry also fails', async () => {
    vi.useFakeTimers();
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      return new Response('rejected', { status: 550 });
    });
    const target = fallbackClient('https://fixture.test', { shouldRetryWithoutAttachments: (error) => error.status === 550 });
    const firstFailure = ask(target).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    const error = await firstFailure;
    expect(error).toBeInstanceOf(GenerationError);
    expect((error as GenerationError).status).toBe(550);
    expect((error as GenerationError).attempts.map((a) => a.status)).toEqual([550, 550, 550, 550, 550, 550, 550, 550]);
    expect(bodies.map(carriesImage)).toEqual([true, true, true, true, false, false, false, false]);

    const secondFailure = ask(target).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    await secondFailure;
    expect(bodies.slice(8).map(carriesImage)).toEqual([true, true, true, true, false, false, false, false]);
  });

  it('keeps default 413 and token-overflow 400 behavior when shouldRetryWithoutAttachments is supplied', async () => {
    const { url, bodies } = await service(carriesImage, 413, OPENRESTY_413);
    const first = await ask(fallbackClient(url, { shouldRetryWithoutAttachments: () => false }));
    expect(first.attempts.map((a) => a.status)).toEqual([413, 200]);
    expect(bodies.map(carriesImage)).toEqual([true, false]);

    server?.close();
    const overflow = await service(carriesImage, 400, JSON.stringify({ error: { code: 'context_length_exceeded', message: 'too long' } }));
    await expect(ask(fallbackClient(overflow.url, { shouldRetryWithoutAttachments: () => false }))).rejects.toMatchObject({ status: 400 });
    expect(overflow.bodies).toHaveLength(1);
  });

  it('retries without attachments after transport retries exhaust on zero-response ECONNRESET and remembers those handles', async () => {
    vi.useFakeTimers();
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      const body = String(init?.body ?? '');
      bodies.push(body);
      if (carriesImage(body)) throw networkError('ECONNRESET', 'read ECONNRESET');
      return okResponse();
    });
    const target = fallbackClient('https://fixture.test');
    const firstPromise = ask(target);
    await vi.advanceTimersByTimeAsync(15_000);
    const first = await firstPromise;
    expect(first.attempts.map((a) => a.status)).toEqual([null, null, null, null, 200]);
    expect(bodies.map(carriesImage)).toEqual([true, true, true, true, false]);
    expect(bodies[4]).toContain(attachmentLeftOut(picture.handle));

    await ask(target);
    expect(bodies.map(carriesImage)).toEqual([true, true, true, true, false, false]);
  });

  it('keeps both attempts and remembers nothing when retry after zero-response ECONNRESET also fails', async () => {
    vi.useFakeTimers();
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      throw networkError('ECONNRESET', 'read ECONNRESET');
    });
    const target = fallbackClient('https://fixture.test');
    const firstFailure = ask(target).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    const error = await firstFailure;
    expect(error).toBeInstanceOf(GenerationError);
    expect((error as GenerationError).status).toBe(0);
    expect((error as GenerationError).attempts.map((a) => a.status)).toEqual([null, null, null, null, null, null, null, null]);
    expect(bodies.map(carriesImage)).toEqual([true, true, true, true, false, false, false, false]);

    const secondFailure = ask(target).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    await secondFailure;
    expect(bodies.slice(8).map(carriesImage)).toEqual([true, true, true, true, false, false, false, false]);
  });

  it('does not retry without attachments on other status 0 network errors', async () => {
    for (const [code, detail] of [['ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:443'], ['ENOTFOUND', 'getaddrinfo ENOTFOUND fixture.test']] as const) {
      vi.useFakeTimers();
      const bodies: string[] = [];
      vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
        bodies.push(String(init?.body ?? ''));
        throw networkError(code, detail);
      });
      const failure = ask(fallbackClient('https://fixture.test')).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(15_000);
      const error = await failure;
      expect(error, code).toBeInstanceOf(GenerationError);
      expect((error as GenerationError).status, code).toBe(0);
      expect(bodies.map(carriesImage), code).toEqual([true, true, true, true]);
      vi.useRealTimers();
    }
  });

  it('does not retry without attachments on ECONNRESET after the server already returned HTTP 200', async () => {
    vi.useFakeTimers();
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      const stream = new ReadableStream<Uint8Array>({
        pull() { throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }); },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    const target = fallbackClient('https://fixture.test');
    const failure = target.respond({ model: 'm', input: [] } as unknown as Request, { context, onEvent: () => {} }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(15_000);
    const error = await failure;
    expect(error).toBeInstanceOf(GenerationError);
    expect((error as GenerationError).attempts.map((a) => a.status)).toEqual([200, 200, 200, 200]);
    expect(bodies.map(carriesImage)).toEqual([true, true, true, true]);
  });

  it('does not retry without attachments after streaming events have been emitted', async () => {
    const emitted: StreamEvent[] = [];
    const seen: boolean[] = [];
    class EmitsThenFails extends BaseProvider {
      async respond(_request: Request, options: GenerateOptions = {}): Promise<Generation> {
        seen.push((options.context ?? []).some((entry) => Boolean(entry.context.blobs?.length)));
        options.onEvent?.({
          type: 'response.output_text.delta', sequence_number: 0, item_id: 'm1', output_index: 0, content_index: 0, delta: 'partial', logprobs: [],
        } as unknown as StreamEvent);
        throw new GenerationError('fetch failed (ECONNRESET: read ECONNRESET)', [], null,
          { instance: 'x', module: 'stub', model: 'm', compatibilityDomain: 'd' }, 0, '',
          { cause: networkError('ECONNRESET', 'read ECONNRESET') });
      }
    }
    const target = new AttachmentFallback(new EmitsThenFails(), {
      media, contextOverflow: isContextOverflow, shouldRetryWithoutAttachments: () => true, log: nullLogger(),
    });
    await expect(target.respond({ model: 'm', input: [] } as unknown as Request, {
      context, onEvent: (event) => emitted.push(event),
    })).rejects.toBeInstanceOf(GenerationError);
    expect(emitted).toHaveLength(1);
    expect(seen).toEqual([true]);
  });

  it('does not retry without attachments when a real Responses stream fails with ECONNRESET after emitting text', async () => {
    const bodies: string[] = [];
    const emitted: StreamEvent[] = [];
    const sse = [
      `data: ${JSON.stringify({ type: 'response.created', sequence_number: 0, response: { id: 'r1', object: 'response', model: 'm', status: 'in_progress', created_at: 1, output: [] } })}\n\n`,
      `data: ${JSON.stringify({ type: 'response.output_item.added', sequence_number: 1, output_index: 0, item: { type: 'message', id: 'm1', role: 'assistant', status: 'in_progress', content: [] } })}\n\n`,
      `data: ${JSON.stringify({ type: 'response.content_part.added', sequence_number: 2, output_index: 0, item_id: 'm1', content_index: 0, part: { type: 'output_text', text: '', annotations: [] } })}\n\n`,
      `data: ${JSON.stringify({ type: 'response.output_text.delta', sequence_number: 3, output_index: 0, item_id: 'm1', content_index: 0, delta: 'partial', logprobs: [] })}\n\n`,
    ].join('');
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      let sent = false;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sent) { sent = true; controller.enqueue(new TextEncoder().encode(sse)); return; }
          throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    const target = fallbackClient('https://fixture.test', { shouldRetryWithoutAttachments: () => true });
    const error = await target.respond({ model: 'm', input: [] } as unknown as Request, {
      context, onEvent: (event) => emitted.push(event),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GenerationError);
    expect((error as GenerationError).partial).not.toBeNull();
    expect(emitted.some((e) => e.type === 'response.output_text.delta')).toBe(true);
    expect(bodies.map(carriesImage)).toEqual([true]);
  });
});
