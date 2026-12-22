/** 广播与发现,只走回环网卡和一个随机端口,不碰局域网。 */
import { expect, it } from 'vitest';
import { nullLogger } from '../../src/core/util.ts';
import { advertise, findCores } from '../../src/link/discovery.ts';
import { LINK_VERSION } from '../../src/link/protocol.ts';

it('广播出来的 Core 带 id、名字、版本和端口;名字超长时截短实例名,记录里的名字不变', async () => {
  // 除 Windows 外,绑在 127.0.0.1 上的套接字收不到发往组播地址的包
  const options = { interface: '127.0.0.1', bind: process.platform === 'win32' ? '127.0.0.1' : '0.0.0.0', port: 20_000 + Math.floor(Math.random() * 20_000), loopback: true };
  const name = '小可'.repeat(20);
  const stop = advertise({ id: 'abcdef0123456789', name, port: 17790 }, nullLogger(), options);
  try {
    const found = await findCores(1500, options);
    expect(found).toMatchObject([{ id: 'abcdef0123456789', name, link: LINK_VERSION }]);
    expect(found[0]!.addresses.every((address) => address.endsWith(':17790'))).toBe(true);
  } finally {
    stop();
  }
});
