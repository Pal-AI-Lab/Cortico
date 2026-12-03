/** Stateless native Responses input: the whole context is replayed on every request. */
import type { Request } from '../../protocol/open-responses/index.ts';
import { inputItem, itemText, type ContextRecord } from '../../protocol/open-responses/context.ts';
import type { GenerateOptions } from '../../core/generation.ts';
import { requestContext } from './native-input.ts';
import { imageBlobs, imageSentEarlier, type CompatMediaOptions } from './history.ts';

type Item = Record<string, unknown>;

/**
 * How past reasoning re-enters the context. `encrypted`: the signed `encrypted_content` block, only
 * when the recorded origin matches this request. `plaintext`: the reasoning text itself, for
 * endpoints whose thinking mode requires the text of every tool-call turn back.
 */
export const REASONING_REPLAYS = ['encrypted', 'plaintext'] as const;
export type ReasoningReplay = (typeof REASONING_REPLAYS)[number];

/**
 * Default `reasoning_text` sent before a function call without a recorded origin in plaintext
 * replay. A missing field, an empty `content`, an empty string and a summary without
 * `reasoning_text` are each rejected, so the padding is one character; it is non-whitespace in case
 * an endpoint trims. It carries no prose by default: what these calls are is the Persona's to say.
 * The operator replaces it per endpoint.
 */
export const SYNTHETIC_REASONING_TEXT = '-';

/** Item types whose `id` is optional on input; the id is the issuing server's resource id. */
const OPTIONAL_ID_TYPES: ReadonlySet<unknown> = new Set(['message', 'function_call', 'function_call_output']);

/**
 * Characters outside the set a Responses endpoint accepts in a function call's `name`. The hosted
 * service states the set in its rejection: `string does not match pattern '^[a-zA-Z0-9_.-]+$'`.
 */
const INVALID_NAME_CHARS = /[^a-zA-Z0-9_.-]/g;

export interface ResponsesInputOptions {
  media?: CompatMediaOptions;
  /** Whether past reasoning re-enters the context; the first synthetic turn is exempt. */
  keepThinking?: () => boolean;
  /** Default `encrypted`. */
  reasoningReplay?: ReasoningReplay;
  /** Plaintext replay only; defaults to `SYNTHETIC_REASONING_TEXT`. Endpoints reject an empty one. */
  syntheticReasoningText?: string;
  /** Plaintext replay only; default true. False sends no synthetic reasoning item. */
  sendSyntheticReasoning?: boolean;
}

/**
 * Encrypted replay: a reasoning item re-enters only with `encrypted_content` and when the recorded
 * instance, module, compatibility domain and model match this request. Plaintext replay: a reasoning
 * item re-enters as `reasoning_text` without its signed block, one with no text only by the encrypted rule; the turn after the last user message is always replayed, earlier
 * turns follow `keepThinking`; unless `sendSyntheticReasoning` is false, a function call without an
 * origin gets a synthetic reasoning item when none already precedes it. System and developer text is joined into instructions.
 * An item recorded from another instance, module or compatibility domain goes out without its
 * optional `id`, since another server rejects ids it did not issue; `call_id` stays, and items
 * without a recorded origin keep theirs.
 * A function call's `name` is whatever string the model wrote, and one character the endpoint does not
 * accept fails the whole request; each such character goes out as `_`. The call still pairs with its
 * output through `call_id`.
 * An image several records refer to goes out once, with the first of them; each later one gets the
 * `imageSentEarlier` line after its text.
 */
export function responsesInput(
  request: Request,
  options: GenerateOptions,
  opts: ResponsesInputOptions = {},
): { input: Item[]; instructions: string | undefined } {
  const input: Item[] = [];
  const systems = request.instructions ? [request.instructions] : [];
  const plaintext = opts.reasoningReplay === 'plaintext';
  const entries = requestContext(request, options);
  const roundStart = plaintext ? lastUserMessage(entries) : -1;
  const sentImages = new Set<string>();
  entries.forEach((entry, index) => {
    const item = entry.item;
    const owner = entry.context.origin;
    const current = options.origin;
    const sameService = !!owner && !!current && owner.instance === current.instance && owner.module === current.module
      && owner.compatibilityDomain === current.compatibilityDomain;
    if (item.type === 'reasoning') {
      if (plaintext) {
        const text = itemText(item);
        if (!entry.context.head && index < roundStart && opts.keepThinking?.() === false) return;
        const wire = inputItem(entry) as Item;
        if (text) {
          wire.content = [{ type: 'reasoning_text', text }];
          delete wire.encrypted_content;
        } else if (!item.encrypted_content || !sameService || owner?.model !== request.model) return;
        input.push(wire);
        return;
      }
      if (!item.encrypted_content) return;
      if (!entry.context.head && opts.keepThinking?.() === false) return;
      if (!sameService || owner?.model !== request.model) return;
    }
    if (item.type === 'message' && (item.role === 'system' || item.role === 'developer')) {
      systems.push(typeof item.content === 'string' ? item.content : item.content.map(part => 'text' in part ? part.text : '').join(''));
      return;
    }
    if (plaintext && opts.sendSyntheticReasoning !== false && item.type === 'function_call' && !entry.context.origin && input.at(-1)?.type !== 'reasoning')
      input.push({
        type: 'reasoning', id: `rs_${item.call_id}`, summary: [],
        content: [{ type: 'reasoning_text', text: opts.syntheticReasoningText ?? SYNTHETIC_REASONING_TEXT }],
      });
    const wire = inputItem(entry) as Item;
    if (owner && current && !sameService && OPTIONAL_ID_TYPES.has(item.type)) delete wire.id;
    if (item.type === 'function_call') wire.name = item.name.replace(INVALID_NAME_CHARS, '_');
    const images = imageBlobs(entry.context.blobs);
    if (opts.media?.enabled() && images.length && (item.type === 'message' || item.type === 'function_call_output')) {
      const field = item.type === 'message' ? 'content' : 'output';
      const content = wire[field];
      const attached: Item[] = [];
      const earlier: string[] = [];
      for (const ref of images) {
        if (sentImages.has(ref.handle)) { earlier.push(imageSentEarlier(ref.handle)); continue; }
        const bytes = opts.media.read(ref.handle);
        if (!bytes) continue;
        sentImages.add(ref.handle);
        attached.push({ type: 'input_image', image_url: `data:${ref.mime};base64,${bytes.toString('base64')}` });
      }
      const note = earlier.join('\n');
      const parts = typeof content === 'string'
        ? [{ type: 'input_text', text: note ? `${content}\n${note}` : content }]
        : [...(content as Item[]), ...(note ? [{ type: 'input_text', text: `\n${note}` }] : [])];
      wire[field] = [...parts, ...attached];
    }
    input.push(wire);
  });
  return { input, instructions: systems.length ? systems.join('\n') : undefined };
}

/** Index of the last user message, -1 when there is none. */
function lastUserMessage(entries: readonly ContextRecord[]): number {
  for (let index = entries.length - 1; index >= 0; index--) {
    const item = entries[index].item;
    if (item.type === 'message' && item.role === 'user') return index;
  }
  return -1;
}
