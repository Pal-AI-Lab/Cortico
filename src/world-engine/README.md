Owner: `src/world-engine/proxy.ts`, `src/world-engine/child.ts`, `src/world-engine/ipc.ts`

# src/world-engine

让一个 World 的本体跑在引擎子进程里。主进程里留一个实现 `World` 接口的代理,Core 仍然只和代理打交道。

## 文件

| 文件 | 内容 |
|---|---|
| `proxy.ts` | `EngineProxy`:代理基类。管子进程的启动、初始化、退出和崩溃后重启,转发工具、面板、存储清除和延迟渲染请求,代子进程调用宿主 |
| `child.ts` | `runEngine`:子进程入口调用它。按 init 创建并启动 World,给它一个经 IPC 实现的 `WorldHost` |
| `ipc.ts` | 两侧之间的消息类型 |

## 一个 World 怎么用

- `engine-child.ts`:调 `runEngine`,给出怎么按 init 创建 World、随状态上报哪些自有数据、上报哪几种界面语言。
- `proxy.ts`:继承 `EngineProxy`,给出 `id`、`label`、`entry`(子进程入口文件)、`init()`,以及静态声明:`tools()`(用 `proxiedTools` 按声明生成)、`webUi()`、`envPromptVars()`。
- `definition.ts` 的 `create` 返回这个代理。

样板是 `src/worlds/minecraft/`。

## 哪些过进程,哪些不过

- 主 → 子的请求:init、工具调用、面板调用、存储清除、延迟事件渲染、关机。
- 主 → 子的单向消息:配置(代理每秒比对配置段,变了整段发过去,面板调用前也会先发)、可选宿主能力的现状。
- 子 → 主的请求:`pushEvent`、取走本 World 来源的待投事件、认知请求。
- 子 → 主的单向消息:日志、用量、延迟事件的登记、状态。
- 状态每秒算一次,有变化才发:`webUi()` 的灯、徽标、链接(每种上报语言一份)、存储占用,以及 World 的自有数据。代理的 `statusDecl(language)`、`storageStat(key)`、`state` 读的是最近一次的状态。
- 子进程里的 `WorldHost` 不提供 `store`、`modelFacts`、`blob` 和 `pushCandidate`;`pushEvent` 不带附件。用到它们的 World 现在不能放进子进程。

## 期限

`EngineProxy.timeouts` 由各 World 给;不给就不设期限,请求只在子进程退出时失败。延迟事件渲染固定等 2.5 秒,短于主循环给它的 3 秒。关机等 15 秒回执,再等 5 秒退出,不退就终止并再等 5 秒;子进程一直不回执也不退出时合起来 25 秒,长于 Core 给 `stop()` 的 20 秒,这时 Core 先按停止超时处理。

## 子进程退出

- 关机或停止期间的退出不处理。
- 其他退出:在途请求全部失败,调用 `onCrash()`(World 在这里决定要不要投事件告诉模型),3 秒后重启。
- Windows 上子进程以 0xC000013A 退出表示控制台被关,代理让宿主进程一起退出。
