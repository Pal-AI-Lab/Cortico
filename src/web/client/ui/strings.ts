import { pick } from '../core/language.ts';
import { S as zhHant } from './strings.zh-Hant.ts';
import { S as ja } from './strings.ja.ts';
import { S as ko } from './strings.ko.ts';
import { S as fr } from './strings.fr.ts';
import { S as de } from './strings.de.ts';
import { S as es419 } from './strings.es-419.ts';
import { S as ptBR } from './strings.pt-BR.ts';
import { S as it } from './strings.it.ts';
import { S as ru } from './strings.ru.ts';

const zh = {
  copy: '复制',
  copyNothing: '没有可复制的内容',
  copied: '已复制',
  copyFailed: '复制失败，已展开文本供手动选取',
  imageReadFailed: '读取图片失败',
  canvasUnsupported: '浏览器不支持 canvas,无法缩放图片',
  imageEncodeFailed: '图片重编码失败',
  fileFallback: '文件',
  imageFallback: '图片',
  notImage: (name: string) => `${name} 不是支持的图片格式(JPEG / PNG / WebP / GIF)`,
  undecodable: (name: string) => `${name} 无法解码`,
  stillTooLarge: (name: string, mb: number) => `${name} 缩放后仍超过 ${mb}MB`,
  lamp: {
    online: '正常',
    loading: '启动中',
    error: '故障',
    offline: '未启用',
  },
  cancel: '取消',
  unsavedTitle: '有未保存的修改',
  leave: '离开',
  proceedAnyway: '仍要继续',
  confirm: '确认',
  gotIt: '知道了',
  close: '✕ 关闭 (Esc)',
  dismiss: '关闭',
  retry: '重试',
  earliest: '最早',
  prevMonth: '上个月',
  nextMonth: '下个月',
  prevYear: '上一年',
  nextYear: '下一年',
  tokens: 'token',
  failed: (raw: string) => `操作没有成功：${raw}`,
  unread: (raw: string) => `没有读取到：${raw}`,
  tooManyImages: (max: number) => `一条消息最多 ${max} 张图`,
  messageInput: '消息输入',
  typeMessage: '输入消息…',
  processingImages: (count: number) => `处理 ${count} 张图片…`,
  sendMessage: '发送消息',
  addImage: '添加图片',
  addImageHint: '添加图片（也可粘贴或拖入）',
  removeImage: (name: string) => `移除 ${name}`,
};

export const en: typeof zh = {
  copy: 'Copy',
  copyNothing: 'Nothing to copy',
  copied: 'Copied',
  copyFailed: 'Copy failed; text expanded for manual selection',
  imageReadFailed: 'Failed to read image',
  canvasUnsupported: 'This browser does not support canvas; cannot resize image',
  imageEncodeFailed: 'Image re-encoding failed',
  fileFallback: 'File',
  imageFallback: 'Image',
  notImage: (name: string) => `${name} is not a supported image format (JPEG / PNG / WebP / GIF)`,
  undecodable: (name: string) => `${name} could not be decoded`,
  stillTooLarge: (name: string, mb: number) => `${name} still exceeds ${mb}MB after resizing`,
  lamp: {
    online: 'online',
    loading: 'starting',
    error: 'error',
    offline: 'disabled',
  },
  cancel: 'Cancel',
  unsavedTitle: 'Unsaved changes',
  leave: 'Leave',
  proceedAnyway: 'Proceed anyway',
  confirm: 'Confirm',
  gotIt: 'Got it',
  close: '✕ Close (Esc)',
  dismiss: 'Close',
  retry: 'Retry',
  earliest: 'Earliest',
  prevMonth: 'Previous month',
  nextMonth: 'Next month',
  prevYear: 'Previous year',
  nextYear: 'Next year',
  tokens: 'tokens',
  failed: (raw: string) => `That did not work: ${raw}`,
  unread: (raw: string) => `This could not be read: ${raw}`,
  tooManyImages: (max: number) => `At most ${max} images per message`,
  messageInput: 'Message input',
  typeMessage: 'Type a message…',
  processingImages: (count: number) => `Processing ${count} image(s)…`,
  sendMessage: 'Send message',
  addImage: 'Add image',
  addImageHint: 'Add image (paste or drop also works)',
  removeImage: (name: string) => `Remove ${name}`,
};

export const S = pick({
  zh, en, 'zh-Hant': zhHant, ja, ko, fr, de, 'es-419': es419, 'pt-BR': ptBR, it, ru,
});
