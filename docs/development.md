<!-- Owner: package.json, vitest.config.ts, tsconfig.json, tsconfig.web.json, .github/workflows/ -->

# 开发

Node 22+,pnpm 11(版本由 `package.json` 的 `packageManager` 指定)。规则在 [AGENTS.md](../AGENTS.md),贡献流程在
[CONTRIBUTING.md](../CONTRIBUTING.md)。

`canvas` 是可选依赖。没有预编译包的平台(如 Windows on Arm)上,`pnpm install` 转去本机编译，编译不成就跳过它，
安装照常完成。

## 命令

| 命令 | 作用 |
|---|---|
| `pnpm start <部署名>` | 启动部署;`pnpm bots` 列出可用部署 |
| `pnpm test` / `pnpm test:watch` | vitest;`pnpm exec vitest run <路径>` 跑一部分 |
| `pnpm run typecheck` | Node 侧 `tsc --noEmit` |
| `pnpm typecheck:web` | 浏览器侧,`tsconfig.web.json` |
| `pnpm build:web` | WebUI 产物:esbuild 分包 + Tailwind,写 `dist/web/` |
| `pnpm dev:webui` | 假数据起 WebUI,`http://127.0.0.1:8848/`;不连真实 API,不起 Core |
| `pnpm logq` | 查运行日志(见 [runs.md](runs.md)) |
| `pnpm check:extension <目录>` | 校验一个扩展包 |
| `pnpm describe:extension <目录>` | 生成扩展包的 describe.json(见 [extensions.md](extensions.md)「自描述」) |
| `pnpm audit:release` | 发布审计:部署资源、明文凭证、异常大文件 |
| `pnpm publish:package` | 生成 npm 发布包 `dist/package`;`--pack` 出 tarball;`--publish` 发布,只由发布 workflow 执行 |
| `pnpm publish:worlds [id…]` | 把内建 World 生成扩展包 `dist/worlds/cortico-world-<id>`,版本同框架;`--pack` / `--publish` 同上,标了 `hold` 的只生成、不发布 |

提交前必须通过 `pnpm test` 与 `pnpm run typecheck`;修改浏览器代码还需通过
`pnpm typecheck:web` 与 `pnpm build:web`。bot 运行期间禁止构建其正在使用的 WebUI 文件。
使用测试、`dev:webui` 或 `scratch/` 下的脚本验证改动,禁止为验证而启动真实 bot。

## 两份 tsconfig

Node 侧与浏览器侧分别配置类型库:`tsconfig.json` 排掉 `src/web/client/**`、`src/web/shared/**`、
各 `webui/**` 与 jsdom 测试;`tsconfig.web.json` 使用 DOM 类型并移除 `@types/node`。
浏览器配置的 `include` 必须覆盖根配置排除的文件,并显式清空继承的 `exclude`。
该配置设有 `files: []`,遗漏上述设置可能导致没有文件被检查而仍以状态 0 退出。
被 Node 侧 import 到的共享文件两边都查。

## 测试

`vitest.config.ts`:`pool: forks`,两个 worker,超时 20 秒,`CORTICO_LANGUAGE=zh`(断言中文
文案,与机器区域无关)。

| 目录 | 覆盖 |
|---|---|
| `tests/*.test.ts` | 部署分层、装配、扩展、路径、发布审计、环境提示词契约、状态灯契约、架构边界 |
| `tests/core/` | 总线、主循环、fork、事件库、附件、成本、上下文;`fixture-*.ts` 是脚本化的模型 |
| `tests/web/` | WebUI:协议、内核、各框架页、面板 bundle、零 diff 验收 |
| `tests/worlds/<id>/` | 各 World |
| `tests/corti-soulmate/`、`tests/cormini/`、`tests/cortiv/` | 三个 Persona |
| `tests/integration/` | 整机:启动即暂停、QQ 起草确认、彩排 |
| `tests/helpers/` | `fake-host.ts`(World 的假宿主)、`mock-onebot.ts`(假 OneBot 协议端) |

测试使用脚本化模型、本地 git 仓库、端口与事件库;World 宿主和平台服务使用 `FakeHost`、
`MockOneBot` 等替身,部分 HTTP 响应由测试提供。测试不访问外部网络。

## 目录

| 路径 | 内容 |
|---|---|
| `bin/cortico.mjs` | 启动器,仅依赖 Node 内建模块;可在安装项目依赖前运行 |
| `src/core/` | Core(见 [src/core/README.md](../src/core/README.md)) |
| `src/bot.ts`、`src/world.ts`、`src/deploy.ts`、`src/paths.ts`、`src/launcher.ts` | 装配、部署与启动 |
| `src/providers/`、`src/protocol/open-responses/` | 模型端点与通信协议 |
| `src/web/` | WebUI |
| `src/extensions/`、`src/extensions.ts` | 扩展装载 |
| `src/worlds/<id>/` | 内建 World |
| `bots/<名>/` | bot 包 |
| `scripts/` | `build-web`、`dev-webui`、`logq`、`extension-check`、`release-audit`、`publish-package`、`publish-worlds`、`migrate-rename`、`generate-open-responses` |
| `templates/extension/<kind>/` | World、Provider、bot 三类扩展的可安装模板 |
| `scratch/`、`deprecated/`、`deployments/`、`extensions/` | 都不进版本控制 |

## 发布

`package.json` 的版本号改动走 PR 合进 `main`,之后在 `main` 上发 release,tag 为 `v<版本号>`:

```bash
gh release create v0.1.4 --target main --notes-file notes.md
```

release 发布后 `.github/workflows/publish.yml` 在 `npm` 环境里排队,维护者在 Actions 页批准后开跑:
tag 与 `package.json` 版本不一致即失败,然后跑类型检查和测试,最后执行
`pnpm run publish:package --publish` 与 `pnpm run publish:worlds --publish`。npm 端每个包都用 trusted publishing 认这个 workflow 文件和 `npm` 环境,
仓库里不存 npm token,发布的包带 provenance。发布失败时修好后在 Actions 里重跑这个任务。

预发布版把版本写成 `0.3.0-beta.1`,建 release 时加 `--prerelease`(两者不一致时任务失败)。它发到 npm 的 `next` 标签,`pnpm add cortico` 装不到;
GitHub 的 releases/latest 不含它,更新提示也不会指向它。

## 文档

`docs/` 每页与每份代码单元的 README 首行写 owner。改 owner 的提交改页。没有代码 owner 的文字
不进 `docs/`。
