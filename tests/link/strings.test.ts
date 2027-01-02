/** 工具回执由模型读:界面文字的引号规则不适用于它们,改动即改模型看到的内容。 */
import { expect, it } from 'vitest';
import { linkText } from '../../src/link/strings.ts';

it('远端 World 的工具回执用词固定', () => {
  const t = linkText('zh');
  expect(t.notConnected('手机')).toBe('「手机」没有连接，这次调用没有执行。');
  expect(t.lostDuringCall('手机')).toBe('调用期间「手机」的连接断了，这次调用有没有执行不确定。');
  expect(t.notRunning('手机')).toBe('「手机」没有启动，这次调用没有执行。');
});
