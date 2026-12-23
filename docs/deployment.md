<!-- Owner: src/paths.ts, src/deploy.ts, src/launcher.ts, src/bot.ts (SHUTDOWN_BUDGET_MS, runShutdown), src/boot.ts, bin/cortico.mjs -->

# 部署

一份部署是一个目录，存放一个 bot 的配置、密钥、Memory 与运行数据，不纳入版本控制。
代码包来自仓库的 `bots/<名>/` 或安装的 bot 扩展；多份部署可以使用同一个代码包。

## 部署根

所有部署的父目录。解析链:进程环境 `CORTICO_HOME` > 仓库根 `.env` 里的 `CORTICO_HOME` >
`<主仓库根>/deployments/`。相对路径按主仓库根解析;未设置覆盖值的 git worktree 使用主仓库的部署根。

部署根下与各部署平级的还有三个共享目录,供该部署根下的部署共用。它们没有
`deployment.json`,启动器列不出它们:

| 目录 | 是什么 |
|---|---|
| `providers/` | 端点表(见 [providers.md](providers.md)) |
| `runtimes/<id>/<版本>/` | 可执行运行时,一个版本一个目录(见 [runtimes.md](runtimes.md)) |
| `models/<owner>/` | 模型文件;owner 是 provider id 或 World id |

## 建一份

```bash
mkdir deployments/mybot
echo '{ "bot": "cormini" }' > deployments/mybot/deployment.json
pnpm start mybot
```

部署根下一份部署都没有时，`pnpm start` 自己建一份 `mybot`(引用 `cormini`)再启动它，写下
`deployment.json` 与开场引导的标记 `.onboarding`；端点与其余设置在 WebUI 里配。已有任何一份部署时
不会发生这件事，手动建的部署也不带那个标记。

`deployment.json` 只有一个字段 `bot`:引用哪个代码包。仓内 `bots/<名>/` 有它就是那个,否则是
`extensions/` 下装的同名 bot 包(见 [extensions.md](extensions.md))。其余文件按需出现:

| 路径 | 是什么 |
|---|---|
| `config.json` | 这份部署的配置,压过包里的默认值(见 [configuration.md](configuration.md)) |
| `.env` | 这份部署里 World 的密钥(`SESSDATA`、`BRAVE_API_KEY`…),一行一个 `NAME=value` |
| `memory/` | Memory。目录名由 Persona 的 `paths.memory` 定(Cormini 与 CortiV 用 `workspace/`) |
| `data/` | 事件、会话、用量和进程状态等运行数据；删除后可重新启动，但原有记录无法恢复 |
| `prompts/` | Persona 文本的部署侧覆盖:`ORIENTATION.md`;`FIRST_TURN_{USER,THINKING,REPLY}.md` 只有这一层 |
| `worlds/<id>/ENV_PROMPT.md` | 某个 World 环境提示词的部署侧覆盖,整份替换。WebUI 编辑写入此文件,「移除部署覆盖」删除此文件 |
| `theme.json` | WebUI 外观页的选择:方案 id、明暗挡位与自定义调色板。没有这个文件时用 `web.theme` |
| `world-layout.json` | WebUI「我的 World」的分组、顺序与折叠状态(`GET`/`POST /api/worlds/layout`,见 [webui.md](webui.md));复制到另一份部署即恢复分组 |
| `avatar.png`、`voices/` | 头像与参考声线 |
| `.onboarding` | 开场引导的一次性标记,自建部署时写下;WebUI 见到它才给引导,操作员开口或按下那颗按钮后删除 |

部署里手改的文本文件支持 UTF-8、带 BOM 的 UTF-8 和 UTF-16 LE,范围见 [windows.md](windows.md#文本文件编码)。

`data/` 里:`runs/index.jsonl` 与 `runs/<run>/`(见 [runs.md](runs.md))、`session-main.jsonl`
等 session 文件(见 [sessions.md](sessions.md))、`usage.jsonl`、`core-state.json`、
`timers.json`、单实例锁 `instance.lock`、重启标志 `.restart-request`。

环境提示词三层:World 自带的 `src/worlds/<id>/ENV_PROMPT.md` → 代码包的
`bots/<名>/worlds/<id>/ENV_PROMPT.md` → 部署的 `worlds/<id>/ENV_PROMPT.md`。后一层整份覆盖前一层。

## 启动

```bash
pnpm start <部署名>
```

| 参数 / 变量 | 作用 |
|---|---|
| `--list`(`pnpm bots`) | 列出部署根下每个含 `deployment.json` 的目录 |
| `--new` | 在命令行里建一份空白部署再启动它:选代码包(仓内 `bots/` 与已装的 bot 类扩展)、起目录名、取个名字;bot 扩展声明了 png 图标时复制成部署的 `avatar.png` |
| 不给名字 | 取 `CORTICO_BOT`;交互式命令行弹菜单,非交互环境只有一份部署时可省略 |
| `--paused`、`CORTICO_START_PAUSED=1` | 启动时暂停事件投递，事件仍写入事件库并排队 |
| `--open`、`CORTICO_OPEN_BROWSER=1` | 启动后打开 WebUI |
| `--host=<地址>`、`--port=<端口>` | WebUI 监听地址与端口,覆盖 `config.json` 的 `web.host` / `web.port`,不写回 |
| `--log-level=<级别>`、`CORTICO_LOG` | 写入日志文件的最低级别，覆盖 `config.json` |
| `--force-second-instance` | 绕过单实例锁 |
| `--extension=<目录>` | 直接从这个目录加载一个扩展包,可写几个;扩展目录里同名的让位,WebUI 里标成内置。应用用它带自己的 bot 包 |
| `--reserve-world=<id>` | 这个 World id 留给宿主自己的本体，可写几次;装着的扩展用了同一个 id 时不加载 |

`activeProvider` 为空或选中连接尚未配置模型时允许启动，可进入 WebUI 完成配置。非空名称必须在端点表里，不在则退出。连接声明的 `secret` 读不到(进程环境
或 `providers/<端点名>/.env`)只警告，允许启动。可在 WebUI「模型提供商」页修改密钥变量名或补填密钥，
保存后下一次模型调用生效，不必重启。

`pnpm start`、`start.bat` 与 `start.sh` 都调用 `bin/cortico.mjs`。它安装缺失的依赖、在 WebUI 产物缺失、不完整或落后于源码时构建，
在一份部署都没有时建一份、在交互式命令行上提供方向键菜单，并创建和监管 bot 子进程。子进程设置 `CORTICO_SUPERVISED=1`；
`CORTICO_START_PAUSED` 未设置时默认为 `1`,重启也走这条路,所以重启回来时事件投递同样是暂停的,
重启回执里写明了这一点。首次启动默认打开 WebUI，
`CORTICO_OPEN_BROWSER=0` 可关闭此行为；重启不再打开浏览器。WebUI 的「重启进程」由此启动器执行。

菜单里一份部署占两行:相对部署根的路径,以及 `bot id - 名字`;颜色取这份部署 WebUI 里的配色方案
(`theme.json`,没有则 `web.theme`),选中的那行路径更亮。末项「新建部署」与 `--new` 是同一条路。
命令行不认色时(非 TTY、`NO_COLOR`、`FORCE_COLOR=0`)只出文字。

`tsx src/launcher.ts <部署名>` 直接运行 bot 进程本身：不装依赖、不建产物、不重启。

启动器自己要用的两个开关也在这个入口上:`--json` 输出菜单要的清单(部署、代码包与各自的颜色),
`--create-deployment=<目录名> --bot=<代码包> [--display-name=<名字>]` 建一份空白部署。

子进程通过 IPC 消息或 `data/.restart-request` 文件请求重启，启动器接受任一方式。
自己监管 `src/launcher.ts` 的宿主(`CORTICO_SUPERVISED=1`、带 IPC 通道)还会收到这几条(`src/boot.ts`):

| 消息 | 时刻 |
|---|---|
| `{ type: 'cortico:ready', dataDir }` | 读完部署、还没开始启动 |
| `{ type: 'cortico:started', port, token }` | WebUI 在监听、World 都起过了。设了访问密码时 `token` 是本机调接口用的(`Authorization: Bearer`),没设时为 null |
| `{ type: 'cortico:start-failed', kind: 'locked', pid, file }`、`{ …, kind: 'ports-busy', from, to }` | 起不来，重起也会碰上同一件事 |
| `{ type: 'cortico:restart' }`、`{ type: 'cortico:shutdown', phase }` | 请求重启;关机的两个阶段 |

受监管时启动器不检查 WebUI 产物是不是新的，由宿主自己管。

设 `CORTICO_EXIT_ON_LOOP_EXIT=1` 时，主循环异常退出后进程也关机并以非零码退出，由宿主重起;不设时 WebUI 留着供查看。
没有重启请求时，崩溃、非零退出和信号退出均不触发自动重启。

## 把 World 放在另一台电脑上

Core 在没有屏幕的服务器上、游戏在自己的电脑上时,在那台电脑上跑一个 Hub。两台机器都装好 Cortico(版本可以不同,Cortico Link 的版本要一样):

```bash
pnpm pair                              # 在 Core 那台:打开远程端口,打出配对码和地址
pnpm hub pair 192.168.1.5:17790 123456 # 在自己的电脑上:配对
pnpm hub add cortico-world-example     # 装一个支持 Cortico Link 的 World
pnpm hub                               # 一直运行
```

装好的 World 出现在 Core 的 World 页上,在那里启用、改配置;更新和卸载只能在装它的那台电脑上做。Hub 断开时 World 仍挂着,它的工具回失败回执,
期间的事件攒在本体那边,连回来补上。`pnpm hub --help` 列出其余命令。

## 关机

SIGINT / SIGTERM / SIGHUP（Windows 另加 SIGBREAK）和未捕获异常触发分步关机。先暂停事件投递，再等正在进行的扩展安装或卸载，
至多 60 秒，期间新的装卸请求回 503；超时后不再等它，也不回滚它改过的配置，`extensions/` 可能停在装了一半的状态。
之后停止 World、Persona 与供应实例、保存状态并关闭 WebUI，合计至多 31 秒。启动器给整个关机 95 秒，到时强制退出。
受监管的子进程（`CORTICO_SUPERVISED`）在关机开始时发 `{ type: 'cortico:shutdown', phase: 'waiting-extensions' }`，
装卸结束或超时后发 `phase: 'stopping'`；宿主在 `stopping` 之后至少留 35 秒再强制结束。
Windows 关闭命令行窗口的处理时限通常为 5 秒，可能不足以完成关机；
正常退出使用 WebUI 的「关机」。系统时限见 [Windows Console 文档](https://learn.microsoft.com/en-us/windows/console/handlerroutine)。

## 多份部署

同一个包起两份:两个目录各有 `deployment.json` 指同一个 `bot`,各自的 `config.json` 给不同
`web.port`。单实例锁按 `data/` 目录隔离,互不影响。

## 迁移

磁盘布局改名时仓库附迁移脚本,`tsx scripts/migrate-rename.ts` 只列计划,`--apply` 才动:
`config.json` 先备份再原子替换,事件库、session 与游标不碰。
