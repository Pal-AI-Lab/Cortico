/** 已发布的 provider 扩展按这个路径导入;仓内没有别的导入方。 */
import { describe, expect, it } from 'vitest';
import { ModelCatalog, ResponsesProvider, buildResponsesBody, type ResponsesProviderOptions } from 'cortico/providers/openai-responses-compat/native.ts';
import * as transport from '../../../src/providers/transport/responses.ts';

describe('openai-responses-compat/native.ts', () => {
  it('旧路径的导出与 transport/responses.ts 是同一批对象', () => {
    const options: ResponsesProviderOptions = { baseUrl: 'https://fixture.test/v1' };
    expect(new ResponsesProvider(options)).toBeInstanceOf(transport.ResponsesProvider);
    expect(ResponsesProvider).toBe(transport.ResponsesProvider);
    expect(ModelCatalog).toBe(transport.ModelCatalog);
    expect(buildResponsesBody).toBe(transport.buildResponsesBody);
  });
});
