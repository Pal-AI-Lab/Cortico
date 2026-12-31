// @vitest-environment jsdom
/** The copy button shows the outcome on itself; text that could not be copied opens for the reader to select. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createWebUi } from '../../src/web/client/ui/index.ts';
import type { WebUi } from '../../src/web/shared/client-panel.ts';

let ui: WebUi, stop: AbortController, writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  stop = new AbortController();
  ui = createWebUi({ memo: { get: (_key: string, otherwise: unknown) => otherwise, set() {} } as never, overlayHost: document.body, signal: stop.signal, doc: document });
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});
afterEach(() => {
  stop.abort();
  document.body.replaceChildren();
  vi.useRealTimers();
  delete (document as { execCommand?: unknown }).execCommand;
});
const press = (button: HTMLButtonElement) => { document.body.append(button); button.click(); };

it('is a small button named 复制 by default', () => {
  expect(ui.copyButton('x').className).toBe('btn sm');
  expect(ui.copyButton('x').textContent).toBe('复制');
  expect(ui.copyButton('x', { size: 'md', variant: 'primary' }).className).toBe('btn primary');
});

it('says so on the button for a moment, without a toast', async () => {
  vi.useFakeTimers();
  const button = ui.copyButton('-113 64 208', { label: '复制坐标', okText: '坐标已复制' });
  press(button);
  await vi.advanceTimersByTimeAsync(0);
  expect(writeText).toHaveBeenCalledWith('-113 64 208');
  expect(button.textContent).toBe('坐标已复制');
  expect(document.querySelector('.toast')).toBeNull();
  // pressed again meanwhile, its own words still come back
  button.click();
  await vi.advanceTimersByTimeAsync(1600);
  expect(button.textContent).toBe('复制坐标');
});

it('turns into a check where the button is a picture', async () => {
  vi.useFakeTimers();
  const button = ui.copyButton('x'), picture = ui.icon('text');
  button.replaceChildren(picture);
  press(button);
  await vi.advanceTimersByTimeAsync(0);
  expect(button.querySelector('svg')).not.toBe(picture);
  expect(button.textContent).toBe('');
  await vi.advanceTimersByTimeAsync(1600);
  expect(button.querySelector('svg')).toBe(picture);
});

it('reads a function when pressed', async () => {
  let live = '第一版';
  const button = ui.copyButton(() => live);
  press(button);
  live = '第二版';
  press(button);
  await vi.waitFor(() => expect(writeText.mock.calls).toEqual([['第一版'], ['第二版']]));
});

it('falls back to execCommand on text that is in the page', async () => {
  writeText.mockRejectedValue(new Error('NotAllowedError'));
  let copied = '';
  Object.assign(document, { execCommand: (command: string) => { copied = document.querySelector('textarea')?.value ?? ''; return command === 'copy'; } });
  const button = ui.copyButton('降级也要能用');
  press(button);
  await vi.waitFor(() => expect(button.textContent).toBe('已复制'));
  expect(copied).toBe('降级也要能用');
  expect(document.querySelector('textarea')).toBeNull();
});

it('opens the text with the reason when neither way works', async () => {
  writeText.mockRejectedValue(new Error('NotAllowedError'));
  const button = ui.copyButton('捞不回来的一段文本', { label: '复制日志' });
  press(button);
  await vi.waitFor(() => expect(document.querySelector('.modaltitle')?.textContent).toBe('复制日志'));
  expect(document.querySelector('.modal pre')!.textContent).toBe('捞不回来的一段文本');
  expect(document.querySelector('.modal .list-problem')!.textContent).toBe('复制失败，已展开文本供手动选取');
  expect(button.textContent).toBe('复制日志');
});

it('says there is nothing to copy when reading the text throws', async () => {
  press(ui.copyButton(() => { throw new Error('gone'); }));
  await vi.waitFor(() => expect(document.body.textContent).toContain('没有可复制的内容'));
});

it('does nothing after the page is gone', async () => {
  const button = ui.copyButton('x');
  stop.abort();
  press(button);
  await Promise.resolve();
  expect(writeText).not.toHaveBeenCalled();
});
