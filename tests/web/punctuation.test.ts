/** The marks between pieces of text on a Chinese page. */
import { expect, it } from 'vitest';
import { joined, listed, named, noted } from '../../src/web/client/core/punctuation.ts';

it('takes half-width marks where no Chinese or Japanese stands on the line', () => {
  expect(joined('deepseek', 'deepseek-v4-pro')).toBe('deepseek, deepseek-v4-pro');
  expect(listed('openai-chat', 'openai-responses')).toBe('openai-chat, openai-responses');
  expect(named('HTTP 502', 'Bad Gateway')).toBe('HTTP 502: Bad Gateway');
  expect(noted('persona', 'main')).toBe('persona (main)');
});

it('takes full-width marks where any stands there', () => {
  expect(joined('深度求索', 'deepseek-v4-pro')).toBe('深度求索，deepseek-v4-pro');
  expect(listed('文本', 'PDF')).toBe('文本、PDF');
  expect(named('密钥', 'missing')).toBe('密钥：missing');
  expect(noted('主意识', 'main')).toBe('主意识（main）');
});
