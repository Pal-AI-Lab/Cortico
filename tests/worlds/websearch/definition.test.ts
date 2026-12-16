/** `WEBSEARCH.create` 造出的代理:真的 fork WebSearch 的引擎子进程,快速配置面板经它读写密钥。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorldContext } from '../../../src/world.ts';
import { WEBSEARCH } from '../../../src/worlds/websearch/definition.ts';
import { type WebSearchConfigSection, type WebSearchPanelState, WEBSEARCH_DEFAULTS, WEBSEARCH_SECRETS } from '../../../src/worlds/websearch/config.ts';
import { FakeHost } from '../../helpers/fake-host.ts';

function context(secrets: Record<string, string>): WorldContext<WebSearchConfigSection> {
  return {
    id: 'websearch',
    cfg: { ...WEBSEARCH_DEFAULTS },
    timezone: 'Asia/Shanghai',
    botName: 'bot',
    botDir: '.',
    packageDir: '.',
    dataDir: '.',
    repoRoot: '.',
    secret: (name) => secrets[name] ?? '',
    storeSecret: (name, value) => { secrets[name] = value; },
    persist: () => {},
    restart: async () => {},
  };
}

describe('WEBSEARCH 定义(引擎子进程)', () => {
  let stop: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await stop?.();
    stop = null;
  });

  it('子进程读得到两家服务的密钥;面板存的密钥写回部署', async () => {
    const secrets: Record<string, string> = { [WEBSEARCH_SECRETS.deepseek]: 'deepseek-key-0123456789' };
    const world = WEBSEARCH.create(context(secrets));
    await world.start(new FakeHost());
    stop = () => world.stop();

    const invoke = world.webUi!('zh').invoke!;
    const before = await invoke('setup', 'state', []) as WebSearchPanelState;
    expect(before.keys.brave).toBeNull();
    expect(before.keys.deepseek).toBe('deepse…6789');

    await invoke('setup', 'setKey', ['brave', 'brave-key-0123456789']);
    await vi.waitFor(() => expect(secrets[WEBSEARCH_SECRETS.brave]).toBe('brave-key-0123456789'));
    const after = await invoke('setup', 'state', []) as WebSearchPanelState;
    expect(after.keys.brave).toBe('brave-…6789');
  });
});
