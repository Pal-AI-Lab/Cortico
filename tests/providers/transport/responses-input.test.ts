/**
 * Responses 无状态重放的思维链形态。加密形态的规则由 tests/core/session-head.test.ts 覆盖;
 * 这里是明文形态:推理项以 reasoning_text 出线,当前轮不受 keepThinking 约束,本地合成的调用前补一项;
 * 另有别的端点记下的项出线时 id 的去留、调用名里端点不收的字符，以及空正文 assistant 消息的过滤。
 */
import { describe, expect, it } from 'vitest';
import { REASONING_REPLAYS, SYNTHETIC_REASONING_TEXT, responsesInput } from '../../../src/providers/transport/responses-input.ts';
import { functionCall, functionResult, message, record } from '../../../src/protocol/open-responses/context.ts';
import type { ContextRecord } from '../../../src/protocol/open-responses/context.ts';

type Item = Record<string, unknown>;

const origin = { instance: 'i', module: 'openai-responses-compat', model: 'm', compatibilityDomain: 'd' };
const request = { model: 'm', input: [] as never[] };

const reasoning = (id: string, text: string, meta: Record<string, unknown> = {}, encrypted?: string): ContextRecord =>
  record({
    type: 'reasoning', id, summary: [], status: 'completed',
    content: text ? [{ type: 'reasoning_text', text }] : [],
    ...(encrypted ? { encrypted_content: encrypted } : {}),
  } as never, meta as never);

const replay = (context: ContextRecord[], keep = true, form: (typeof REASONING_REPLAYS)[number] = 'plaintext') =>
  responsesInput(request, { context, origin }, { keepThinking: () => keep, reasoningReplay: form }).input;

const reasoningItems = (input: Item[]) => input.filter((item) => item.type === 'reasoning');

describe('responsesInput 明文形态', () => {
  it('合成推理的填充非空且非空白:端点拒收缺字段、空 content、空串与只有 summary 的推理项', () => {
    expect(SYNTHETIC_REASONING_TEXT).not.toBe('');
    expect(SYNTHETIC_REASONING_TEXT.trim()).not.toBe('');
  });

  it('填充由端点配置给出,缺省用默认', () => {
    const context = [message('user', 'hi'), functionCall('evf_1', 'external_event_frame', '{}'), functionResult('evf_1', 'x')];
    const textOf = (syntheticReasoningText?: string) => {
      const input = responsesInput(request, { context, origin }, { reasoningReplay: 'plaintext', ...(syntheticReasoningText ? { syntheticReasoningText } : {}) }).input;
      return (input.find((item) => item.type === 'reasoning')!.content as Array<{ text: string }>)[0].text;
    };
    expect(textOf()).toBe(SYNTHETIC_REASONING_TEXT);
    expect(textOf('这条调用由运行时发出。')).toBe('这条调用由运行时发出。');
  });

  it('填充开关关掉:合成调用前不补推理,记录里的推理照回', () => {
    const context = [message('user', 'hi'), functionCall('evf_1', 'external_event_frame', '{}'), functionResult('evf_1', 'x'), reasoning('own', '想了想', { origin })];
    const input = responsesInput(request, { context, origin }, { reasoningReplay: 'plaintext', sendSyntheticReasoning: false }).input;
    expect(reasoningItems(input).map((item) => item.id)).toEqual(['own']);
  });

  it('有文字的推理项以 reasoning_text 出线,不看 origin,不带签名块;只有签名块的按加密形态的来源规则;都没有的不出线', () => {
    const context = [
      message('user', 'hi'),
      reasoning('own', '想了想', { origin }),
      reasoning('foreign', '别家的', { origin: { ...origin, model: 'other' } }),
      reasoning('signed', '带签名', { origin }, 'sig'),
      reasoning('sigOnly', '', { origin }, 'sig2'),
      reasoning('foreignSig', '', { origin: { ...origin, model: 'other' } }, 'sig3'),
      reasoning('empty', ''),
    ];
    const items = reasoningItems(replay(context));
    expect(items.map((item) => item.id)).toEqual(['own', 'foreign', 'signed', 'sigOnly']);
    expect(items[0].content).toEqual([{ type: 'reasoning_text', text: '想了想' }]);
    expect(items[2]).toEqual(expect.objectContaining({ content: [{ type: 'reasoning_text', text: '带签名' }] }));
    expect(items[2]).not.toHaveProperty('encrypted_content');
    expect(items[3]).toMatchObject({ encrypted_content: 'sig2' });
  });

  it('keepThinking 关:最后一条 user 消息之后的推理照回,之前的不回,开头豁免', () => {
    const context = [
      reasoning('head', '开场', { head: true }),
      message('user', '第一问'),
      reasoning('past', '上一轮'),
      message('assistant', '上一答'),
      message('user', '第二问'),
      reasoning('current', '这一轮'),
      functionCall('c1', 'tool', '{}', { origin }),
      functionResult('c1', 'done'),
    ];
    expect(reasoningItems(replay(context, false)).map((item) => item.id)).toEqual(['head', 'current']);
    expect(reasoningItems(replay(context, true)).map((item) => item.id)).toEqual(['head', 'past', 'current']);
  });

  it('没有 origin 的调用前补一项合成推理;模型自己的调用和已有推理在前的调用不补', () => {
    const context = [
      message('user', 'hi'),
      reasoning('r1', '想', { origin }),
      functionCall('own', 'tool', '{}', { origin }),
      functionResult('own', 'ok'),
      functionCall('evf_7', 'external_event_frame', '{}'),
      functionResult('evf_7', '[1 new event] x'),
      reasoning('pinned', '钉住的'),
      functionCall('head_call', 'tool', '{}'),
      functionResult('head_call', 'ok'),
    ];
    const input = replay(context);
    const types = input.map((item) => `${item.type}:${item.id ?? item.call_id}`);
    expect(types).toEqual([
      'message:' + input[0].id,
      'reasoning:r1',
      'function_call:' + input[2].id,
      'function_call_output:' + input[3].id,
      'reasoning:rs_evf_7',
      'function_call:' + input[5].id,
      'function_call_output:' + input[6].id,
      'reasoning:pinned',
      'function_call:' + input[8].id,
      'function_call_output:' + input[9].id,
    ]);
    expect(input[4]).toEqual({ type: 'reasoning', id: 'rs_evf_7', summary: [], content: [{ type: 'reasoning_text', text: SYNTHETIC_REASONING_TEXT }] });
  });

  it('加密形态(默认)不补合成推理,明文推理项不出线', () => {
    const context = [message('user', 'hi'), reasoning('r1', '想', { origin }), functionCall('evf_1', 'external_event_frame', '{}'), functionResult('evf_1', 'x')];
    for (const form of [undefined, 'encrypted'] as const) {
      const input = responsesInput(request, { context, origin }, { keepThinking: () => true, ...(form ? { reasoningReplay: form } : {}) }).input;
      expect(input.map((item) => item.type)).toEqual(['message', 'function_call', 'function_call_output']);
    }
  });
});

describe('responsesInput 跨端点的项 id', () => {
  it('别的端点记下的调用去掉 id、call_id 不变;同一端点换模型和没有来源的项保留 id', () => {
    const foreign = { ...origin, instance: 'other', compatibilityDomain: 'other' };
    const context = [
      message('user', 'hi'),
      record({ type: 'function_call', id: '0f6c2b1e-7d4a-4c1b-9e2f-3a5b6c7d8e9f', call_id: 'call_a', name: 'look', arguments: '{}', status: 'completed' }, { origin: foreign }),
      functionCall('call_b', 'look', '{}', { origin: { ...origin, model: 'other' } }),
      functionResult('call_b', 'x'),
    ];
    const input = replay(context, true, 'encrypted');
    expect(input[1]).not.toHaveProperty('id');
    expect(input[1].call_id).toBe('call_a');
    expect(input[2].id).toBe(context[2].item.id);
    expect(input[3].id).toBe(context[3].item.id);
  });
});

describe('responsesInput 历史调用的名字', () => {
  it('名字里端点不收的字符换成下划线出线;call_id 和回执不变，记录不改', () => {
    const context = [
      message('user', 'hi'),
      functionCall('call_a', 'app::pet_say', '{"text":"hi"}', { origin: { ...origin, instance: 'other' } }),
      functionResult('call_a', '[unknown tool]'),
      functionCall('call_b', 'pet.say-2', '{}', { origin }),
      functionResult('call_b', 'ok'),
    ];
    const input = replay(context, true, 'encrypted');
    expect(input[1]).toMatchObject({ type: 'function_call', name: 'app__pet_say', call_id: 'call_a', arguments: '{"text":"hi"}' });
    expect(input[2]).toMatchObject({ type: 'function_call_output', call_id: 'call_a', output: '[unknown tool]' });
    expect(input[3]).toMatchObject({ name: 'pet.say-2', call_id: 'call_b' });
    expect(context[1].item).toMatchObject({ name: 'app::pet_say' });
  });
});

describe('responsesInput 空正文的 assistant 消息', () => {
  it('跳过空文本与纯空白的 assistant 消息;保留正文、refusal、工具调用与非 assistant 消息，记录不改', () => {
    const context: ContextRecord[] = [
      message('user', ''),
      message('assistant', '', { origin }),
      message('assistant', '  \n\t ', { origin }),
      record({ type: 'message', id: 'msg_empty_parts', role: 'assistant', status: 'completed', content: [] }, { origin }),
      record({ type: 'message', id: 'msg_empty_str', role: 'assistant', status: 'completed', content: '' }, { origin }),
      functionCall('call_1', 'look', '{}', { origin }),
      functionResult('call_1', 'ok'),
      record({
        type: 'message', id: 'msg_refusal', role: 'assistant', status: 'completed',
        content: [{ type: 'refusal', refusal: 'cannot comply' }],
      }, { origin }),
      message('assistant', 'done', { origin }),
    ];
    const snapshot = JSON.stringify(context);
    const input = replay(context, true, 'encrypted');
    expect(input.map((item) => item.type === 'message' ? `${item.role}:${item.id}` : `${item.type}:${item.call_id}`)).toEqual([
      `user:${context[0].item.id}`,
      'function_call:call_1',
      'function_call_output:call_1',
      'assistant:msg_refusal',
      `assistant:${context[8].item.id}`,
    ]);
    expect(JSON.stringify(context)).toBe(snapshot);
  });
});
