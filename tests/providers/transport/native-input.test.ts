/**
 * 原生出线的上下文投影:不是合法 JSON 的 arguments 在 Responses 与 Chat Completions 出线时换成
 * 合法 JSON 的记号，回执和 session 记录不变，合法的参数逐字不变;Chat 重放跳过完全空的 assistant 轮次。
 */
import { expect, it } from 'vitest';
import { functionCall, functionResult, inputItem, message, record } from '../../../src/protocol/open-responses/context.ts';
import {
  FOLD_ARGS_PLACEHOLDER, NOT_EXECUTED_INCOMPLETE, NOT_EXECUTED_STREAM_ABORTED, REPLAY_ARGS_FOLDED, REPLAY_ARGS_INVALID,
} from '../../../src/core/markers.ts';
import { nativeChatInput, requestContext } from '../../../src/providers/transport/native-input.ts';
import { responsesInput } from '../../../src/providers/transport/responses-input.ts';

it.each([NOT_EXECUTED_STREAM_ABORTED, NOT_EXECUTED_INCOMPLETE])('replays a malformed historical call paired with %s', marker => {
  const entries = [functionCall('partial', 'inspect', '{}{}{}'), functionCall('ran', 'inspect', '{"slot":2}'),
    functionResult('ran', 'real receipt'), functionResult('partial', marker)];
  const historical = JSON.stringify(entries);
  const request = { model: 'test', input: entries.map(inputItem) };
  const native = responsesInput(request, {}).input;
  expect(native.filter(item => item.type === 'function_call').map(item => [item.call_id, item.arguments]))
    .toEqual([['partial', REPLAY_ARGS_INVALID], ['ran', '{"slot":2}']]);
  expect(native.filter(item => item.type === 'function_call_output').map(item => [item.call_id, item.output]))
    .toEqual([['ran', 'real receipt'], ['partial', marker]]);
  const chat = nativeChatInput(request, { context: entries });
  expect(chat[0].tool_calls![0].function.arguments).toBe(REPLAY_ARGS_INVALID);
  expect(chat.filter(row => row.role === 'tool').map(row => row.tool_call_id)).toEqual(['ran', 'partial']);
  expect(JSON.stringify(entries)).toBe(historical);
});

it('tells folded arguments apart from other invalid ones and adds no output', () => {
  const context = [functionCall('folded', 'read', FOLD_ARGS_PLACEHOLDER), functionResult('folded', 'ran'), functionCall('orphan', 'read', '{')];
  const input = responsesInput({ model: 'test', input: context.map(inputItem) }, {}).input;
  expect(input.map(item => item.arguments ?? item.output)).toEqual([REPLAY_ARGS_FOLDED, 'ran', REPLAY_ARGS_INVALID]);
});

it('returns the same context when every argument is valid JSON', () => {
  const context = [functionCall('good', 'read', '{  }'), functionResult('good', NOT_EXECUTED_STREAM_ABORTED)];
  expect(requestContext({ model: 'test' }, { context })).toBe(context);
});

it('omits empty assistant turns while preserving tool_calls with empty string content, reasoning_content and refusals', () => {
  const context = [
    message('user', 'hi'),
    message('assistant', '', { responseId: 'r_empty' }),
    message('assistant', ' \n\t ', { responseId: 'r_blank' }),
    record({ type: 'reasoning', id: 'rs_empty', summary: [], content: [], encrypted_content: 'sig' }, { responseId: 'r_sig_only' }),
    message('assistant', '', { responseId: 'r_tool' }),
    functionCall('c1', 'look', '{}', { responseId: 'r_tool' }),
    functionResult('c1', 'seen'),
    record({ type: 'reasoning', id: 'rs_1', summary: [], content: [{ type: 'reasoning_text', text: 'thinking' }] }, { responseId: 'r_reason' }),
    message('assistant', '', { responseId: 'r_reason' }),
    record({
      type: 'message', id: 'msg_refusal', role: 'assistant', status: 'completed',
      content: [{ type: 'refusal', refusal: 'cannot comply' }],
    }, { responseId: 'r_refusal' }),
    message('assistant', 'done', { responseId: 'r_done' }),
  ];
  const snapshot = JSON.stringify(context);
  const messages = nativeChatInput({ model: 'test', input: [] }, { context });
  expect(messages).toEqual([
    { role: 'user', content: 'hi', parts: undefined, blobs: undefined },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'look', arguments: '{}' } }] },
    { role: 'tool', content: 'seen', parts: undefined, tool_call_id: 'c1', blobs: undefined },
    { role: 'assistant', content: '', reasoning_content: 'thinking' },
    { role: 'assistant', content: 'cannot comply' },
    { role: 'assistant', content: 'done' },
  ]);
  expect(JSON.stringify(context)).toBe(snapshot);
});
