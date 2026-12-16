Owner: `src/world-engine/proxy.ts`, `src/world-engine/child.ts`, `src/world-engine/context-proxy.ts`, `src/world-engine/context-child.ts`, `src/world-engine/ipc.ts`

# src/world-engine

让一个 World 的本体跑在引擎子进程里。主进程里留一个实现 `World` 接口的代理,Core 仍然只和代理打交道。

## 文件

| 文件 | 内容 |
|---|---|
| `proxy.ts` | `EngineProxy`:代理基类。管子进程的启动、初始化、退出和崩溃后重启,转发工具、面板、存储清除和延迟渲染请求,代子进程调用宿主 |
| `child.ts` | `runEngine`:子进程入口调用它。按 init 创建并启动 World,给它一个经 IPC 实现的 `WorldHost` |
| `context-proxy.ts` | `ContextEngineProxy`:不用自己写代理的 World 用它。同一个按 `WorldContext` 创建 World 的工厂,在主进程造一个不启动的实例提供静态声明,在子进程造运行的那个 |
| `context-child.ts` | `runContextEngine`:上一项对应的子进程入口,把 init 还原成 `WorldContext` |
| `ipc.ts` | 两侧之间的消息类型 |

## 一个 World 怎么用

两种接法。

**用现成的代理。** 静态声明读一个没启动的实例就够时:

- 导出一个 `create(ctx: WorldContext)` 工厂。
- `engine-child.ts` 只有一句 `runContextEngine(create)`。主进程要读子进程里 World 的某个现值时,给它第二个参数,那份数据随状态每秒报上来;再写一个继承 `ContextEngineProxy` 的代理经 `this.state` 读(样板是 `src/worlds/console/` 的在线人数)。
- `definition.ts` 的 `create` 返回 `new ContextEngineProxy({ ctx, create, entry, label, secretNames, acceptsMimes })`;`secretNames` 列出它经 `ctx.secret` 读的全部密钥名,`acceptsMimes` 列出它经 `host.modelFacts.accepts` 问的全部 MIME,没列的在子进程里读会抛错。

主进程也用这个工厂造一个实例,不启动,只读它的声明;子进程每次起来时重造一个,让它和子进程里那个按同一份配置创建。构造函数里做的事因此两个进程各做一遍,要经得起这样做:只读自己的状态文件可以,开端口、连网络不行。

子进程没起(World 未启用)时,面板调用、存储和环境提示词变量落在主进程那个实例上;起来之后转给子进程。样板是 `src/worlds/websearch/`。

**自己写代理。** 构造就要加载重依赖,或者子进程没起时主进程要有自己的做法:

- `engine-child.ts`:调 `runEngine`,给出怎么按 init 创建 World、随状态上报哪些自有数据、上报哪几种界面语言。
- `proxy.ts`:继承 `EngineProxy`,给出 `id`、`label`、`entry`(子进程入口文件)、`init()`,以及静态声明:`tools()`(用 `proxiedTools` 按声明生成)、`webUi()`、`envPromptVars()`。
- `definition.ts` 的 `create` 返回这个代理。

样板是 `src/worlds/minecraft/`。

## 哪些过进程,哪些不过

- 主 → 子的请求:init、工具调用、面板调用、存储清除、延迟事件渲染、候选投影、环境提示词变量、关机(回执带停止之后的关机核验结果)。
- 主 → 子的单向消息:配置、声明过的密钥、模型事实(代理每秒比对,变了整份发过去,工具和面板调用前也会先发)、可选宿主能力的现状、一轮结束的通知、面板推送连接的接上、来帧和断开。
- 子 → 主的请求:`pushEvent` 与 `pushCandidate`(附件转成 base64)、`storeAsync` 的查询、`blobAsync`、取走本 World 来源的待投事件、认知请求、重启这个 World。
- 子 → 主的单向消息:日志、用量、延迟事件的登记、状态、存密钥、写回配置段(子进程先改自己那份)、往面板推送连接发帧和关掉它。
- 工具执行期间经 `ctx.queueExternalEvents` 交出的事件随工具回执回到主进程。
- `pushCandidate` 的投影函数留在子进程,主进程给 Core 的是一个返回 Promise 的替身,投递时去子进程调;同一个函数始终对应同一个替身,Core 的分组不变。
- 面板推送连接由代理的 `bridgeStream` 接到子进程 World 的 `webUi().stream`;子进程退出时这些连接被关掉,由对端重连。`ContextEngineProxy` 在子进程没起时把连接接在主进程实例上,子进程起来时关掉它们。
- 工具在子进程里抛的错,`ContextEngineProxy` 原样抛给 Core;子进程不可用时回一条失败回执。
- 状态每秒算一次,有变化才发:`webUi()` 的灯、徽标、链接(每种上报语言一份)、存储占用,以及 World 的自有数据。代理的 `statusDecl(language)`、`storageStat(key)`、`state` 读的是最近一次的状态。
- 子进程里的 `WorldHost` 不提供同步的 `store` 和 `blob`(用 `storeAsync`、`blobAsync`),也不提供 `withdrawPending`、`promotePending`、`llmStalls`;`modelFacts` 读的是主进程最近推来的快照。钩子里只有 `onTurnEnded` 转给子进程,`outputTap`、`onRunPhase`、`onEventsSettled`、`onHandoffEnded` 不转;延迟事件的 `render` 只带回正文,不带附件。用到这些的 World 现在不能放进子进程。
- `ctx.persist` 在子进程里是通知:主进程写配置文件失败时,子进程里的调用方收不到这个错。

## 期限

`EngineProxy.timeouts` 由各 World 给;不给就不设期限,请求只在子进程退出时失败。延迟事件渲染固定等 2.5 秒,短于主循环给它的 3 秒。关机等 15 秒回执,再等 5 秒退出,不退就终止;合起来在 Core 给 `stop()` 的 20 秒之内。

## 子进程退出

- 关机或停止期间的退出不处理。
- 其他退出:在途请求全部失败,调用 `onCrash()`(World 在这里决定要不要投事件告诉模型),3 秒后重启。
- Windows 上子进程以 0xC000013A 退出表示控制台被关,代理让宿主进程一起退出。
