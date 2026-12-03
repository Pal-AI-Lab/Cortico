/** Chat 请求消息的渲染:多条消息引用同一张图片时字节出线几次。 */
import { describe, expect, it } from 'vitest';
import { blobLine } from '../../../src/core/blobs.ts';
import type { BlobRef } from '../../../src/core/types.ts';
import { imageSentEarlier, renderMessagesWithMedia } from '../../../src/providers/transport/history.ts';
import type { NativeChatMessage } from '../../../src/providers/transport/native-types.ts';

describe('renderMessagesWithMedia', () => {
  it('多条消息引用同一张图片时字节只随第一条出线，后面每条的正文后补一行说明', () => {
    const picture: BlobRef = { handle: 'log:0123456789abcdef0123.png', mime: 'image/png', fallbackText: 'Image' };
    const other: BlobRef = { handle: 'log:fedcba9876543210fedc.png', mime: 'image/png', fallbackText: 'Image' };
    const stored: Record<string, Buffer> = { [picture.handle]: Buffer.from('one'), [other.handle]: Buffer.from('two') };
    const image = (ref: BlobRef) => ({ type: 'image_url', image_url: { url: `data:${ref.mime};base64,${stored[ref.handle].toString('base64')}` } });
    const messages: NativeChatMessage[] = [
      { role: 'user', content: `look
${blobLine(picture)}`, blobs: [picture] },
      { role: 'tool', content: `${blobLine(picture)}
${blobLine(other)}`, tool_call_id: 'call_a', blobs: [picture, other] },
      { role: 'user', content: `again
${blobLine(picture)}`, blobs: [picture] },
    ];
    const [first, second, third] = renderMessagesWithMedia(messages, { enabled: () => true, read: (handle) => stored[handle] ?? null });
    expect(first.content).toEqual([{ type: 'text', text: messages[0].content }, image(picture)]);
    const note = imageSentEarlier(picture.handle);
    expect(second.content).toEqual([{ type: 'text', text: `${messages[1].content}\n${note}` }, image(other)]);
    expect(third.content).toBe(`${messages[2].content}\n${note}`);
  });
});
