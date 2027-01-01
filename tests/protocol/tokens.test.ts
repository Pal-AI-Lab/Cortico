/**
 * 推理项的本地估算只计明文:签名块是密文,长度不代表它解码出的推理 token 数(#272、#559)。
 */
import { describe, expect, it } from 'vitest';
import { record } from '../../src/protocol/open-responses/context.ts';
import { encryptedOnlyReasoning, estimateMessagesTokens, estimateTokens } from '../../src/protocol/open-responses/tokens.ts';

const reasoning = (fields: Record<string, unknown>) =>
  record({ type: 'reasoning', id: 'r', summary: [], status: 'completed', ...fields } as never);

describe('estimateMessagesTokens 推理项', () => {
  it('有推理文字时只计文字,不计签名块', () => {
    const block = 'x'.repeat(400);
    const text = [{ type: 'reasoning_text', text: '想了想' }];
    expect(estimateMessagesTokens([reasoning({ content: text, encrypted_content: block })]))
      .toBe(estimateMessagesTokens([reasoning({ content: text })]));
  });

  it('只有摘要和签名块时只计摘要与结构开销,签名块长度不参与估算', () => {
    const block = 'x'.repeat(400);
    expect(estimateMessagesTokens([reasoning({ summary: [{ type: 'summary_text', text: '摘要' }], encrypted_content: block })]))
      .toBe(8 + estimateTokens('摘要'));
  });

  it('只有签名块时只计结构开销,密文再长估算也不变', () => {
    const short = reasoning({ summary: [], content: [], encrypted_content: 'A'.repeat(10) });
    const long = reasoning({ summary: [], content: [], encrypted_content: 'A'.repeat(39820) });
    expect(estimateMessagesTokens([short])).toBe(8);
    expect(estimateMessagesTokens([long])).toBe(8);
    const nine = Array.from({ length: 9 }, (_, i) =>
      reasoning({ id: `rs_${i}`, summary: [], content: [], encrypted_content: 'A'.repeat(5304 + i * 1000) }));
    expect(estimateMessagesTokens(nine)).toBe(72);
    expect(encryptedOnlyReasoning(short.item)).toBe(true);
    expect(encryptedOnlyReasoning(reasoning({ summary: [{ type: 'summary_text', text: '摘要' }], encrypted_content: 'sig' }).item)).toBe(false);
  });
});
