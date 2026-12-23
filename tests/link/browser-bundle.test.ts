/** 本体侧库能直接打进网页:不引用 Node 的模块,也不依赖 `process`、`Buffer` 这些全局。 */
import { expect, it } from 'vitest';
import * as esbuild from 'esbuild';
import { resolve } from 'node:path';

it('body.ts、transport-ws.ts 与 core/describe.ts 按浏览器平台打包,没有 Node 模块和 Node 全局', async () => {
  const { outputFiles, metafile } = await esbuild.build({
    stdin: { contents: `export { runLinkBody } from './src/link/body.ts'; export { webSocketLink } from './src/link/transport-ws.ts'; export { describeTools } from './src/core/describe.ts';`, resolveDir: resolve(import.meta.dirname, '../..'), loader: 'ts' },
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022', write: false, metafile: true, logLevel: 'silent',
  });
  const code = outputFiles[0]!.text;
  expect(Object.keys(metafile.inputs).filter((file) => file.startsWith('src/')).sort()).toEqual([
    'src/core/describe.ts', 'src/core/language.ts', 'src/link/body.ts', 'src/link/declare.ts', 'src/link/peer.ts', 'src/link/protocol.ts', 'src/link/transport-ws.ts',
  ]);
  expect(code).not.toMatch(/\bBuffer\b|\brequire\(/);
});
