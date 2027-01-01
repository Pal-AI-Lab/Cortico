import { itemText, type ContextRecord, type Item } from './context.ts';

/** Approximate context occupancy shared by runtime and WebUI; excludes native wire overhead. */
export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x30ff) ||
      (code >= 0xff00 && code <= 0xffef)
    )
      cjk++;
    else other++;
  }
  return Math.ceil(cjk * 0.6 + other * 0.3);
}

/**
 * An encrypted block is ciphertext: its length does not measure the reasoning tokens the upstream
 * decodes it to, so a reasoning item with no recorded text counts only its structural overhead and
 * the caller marks its occupancy unknown.
 */
export function encryptedOnlyReasoning(item: Item): boolean {
  return item.type === 'reasoning' && !!item.encrypted_content && !itemText(item);
}

export function estimateMessagesTokens(messages: readonly ContextRecord[]): number {
  return messages.reduce(
    (total, { item }) =>
      total + 8 + estimateTokens(item.type === 'function_call' ? item.name + item.arguments : itemText(item)),
    0,
  );
}
