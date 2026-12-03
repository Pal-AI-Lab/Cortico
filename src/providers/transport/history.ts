import type { NativeChatMessage } from './native-types.ts';
import type { ToolSchema } from '../../core/types.ts';
export function dropPastThinking(messages: NativeChatMessage[]): NativeChatMessage[] {
  return messages.map((m) =>
    m.role === 'assistant' && m.reasoning_content && !m.head
      ? { ...m, reasoning_content: '' }
      : m,
  );
}

/** 线上不带 blobs 字段:句柄是 core 内部形态,分片渲染(若有)另行处理。 */
export function dropBlobsField(m: NativeChatMessage): NativeChatMessage {
  if (m.blobs === undefined) return m;
  const { blobs: _drop, ...rest } = m;
  return rest as NativeChatMessage;
}

export function dropHeadMark(m: NativeChatMessage): NativeChatMessage {
  return { role: m.role, content: m.content,
    ...(m.reasoning_content !== undefined ? { reasoning_content: m.reasoning_content } : {}),
    ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
    ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}), ...(m.parts ? { parts: m.parts } : {}) };
}

export interface CompatMediaOptions {
  enabled: () => boolean;
  read: (ref: string) => Buffer | null;
}

/** 升格出去的分片只有图片一种;别的附件只留正文里那行 [blob ...]。 */
export function imageBlobs<T extends { mime: string }>(refs: readonly T[] | undefined): T[] {
  return (refs ?? []).filter((r) => r.mime.startsWith('image/'));
}

/** 一次请求里字节已随前面的记录发出的图片，在后面引用它的记录正文后补这一行，一张图片一行。 */
export const imageSentEarlier = (handle: string): string =>
  `[${handle} not sent again: the same image is attached where this handle first appears above]`;

/** OpenAI function 格式的 tools 段(各 chat 方言共用)。 */
export function mapTools(tools?: ToolSchema[]): Array<Record<string, unknown>> | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/**
 * 渲染 Chat 请求消息，移除内部 blobs 字段。仅在 keepReasoning 时保留非空 reasoning_content。
 * 启用媒体时将可读取的图片附件转换为 data URL 内容块；其余附件跳过，原文本引用仍保留。
 * 多条消息引用同一张图片时只在第一条带字节，后面每条的正文后补一行 `imageSentEarlier`;
 * 追加的文本分片以换行开头，因为 Chat 拼接文本分片时不加分隔。
 */
export function renderMessagesWithMedia(
  messages: NativeChatMessage[],
  media?: CompatMediaOptions,
  opts?: { keepReasoning?: boolean },
): Array<Record<string, unknown>> {
  const renderMedia = media?.enabled() === true ? media : undefined;
  const sentImages = new Set<string>();
  return messages.map((m) => {
    const refs = imageBlobs(m.blobs);
    const { reasoning_content: _r, parts: _parts, ...rest } = dropHeadMark(m);
    const base = { ...rest, content: m.parts ?? m.content } as Record<string, unknown>;
    if (opts?.keepReasoning && m.reasoning_content) base.reasoning_content = m.reasoning_content;
    if (!renderMedia || !refs.length) return base;
    const images: Array<Record<string, unknown>> = [];
    const earlier: string[] = [];
    for (const r of refs) {
      if (sentImages.has(r.handle)) { earlier.push(imageSentEarlier(r.handle)); continue; }
      const bytes = renderMedia.read(r.handle);
      if (!bytes) continue;
      sentImages.add(r.handle);
      images.push({
        type: 'image_url',
        image_url: { url: `data:${r.mime};base64,${bytes.toString('base64')}` },
      });
    }
    if (!images.length && !earlier.length) return base;
    const note = earlier.join('\n');
    const text = note ? `${m.content}\n${note}` : m.content;
    if (!m.parts && !images.length) return { ...base, content: text };
    const parts = m.parts ? [...m.parts, ...(note ? [{ type: 'text', text: `\n${note}` }] : [])] : [{ type: 'text', text }];
    return { ...base, content: [...parts, ...images] };
  });
}
