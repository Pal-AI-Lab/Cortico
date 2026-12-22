Owner: `src/core/core.ts`, `src/core/types.ts`, `src/core/loop.ts`, `src/core/bus.ts`

# src/core

Core 管理 session、事件流与模型调用的生命周期，包括事件投递、调度、上下文交接、工具执行、
容量限制、错误隔离和 Provider。Persona 定义上下文语义；Core 使用的事件封装、错误和截断记号
在 `markers.ts` 中定义。

## 文件

| 文件 | 职责 |
|---|---|
| `types.ts` | 全部契约:`Persona`、`World`、`WorldHost`、`CoreApi`、事件、工具、日志、配置类型 |
| `core.ts` | Core 装配，`Persona` / `CoreApi` 的边界 |
| `loop.ts` | 主 session 的模型调用循环、事件投递、上下文交接执行 |
| `bus.ts` | `WakeBus`：合批事件总线、四种触发模式、FIFO 顺序、暂停与投递闸门 |
| `fork.ts` | 临时 session 的工具循环 |
| `session.ts`、`sessions.ts` | 常驻 session 的追加式上下文；各 session 的状态与用量记录 |
| `event-store.ts` | 按 run 分片的 JSONL 事件库,cursor 跨 run 全局单调 |
| `state.ts`、`run.ts`、`timers.ts` | `core-state.json`;run 目录;通用持久定时器 |
| `transcript.ts`、`tool-log.ts`、`usage-log.ts` | 主 session 副本、工具调用记录、用量记录 |
| `cost.ts`、`billing.ts`、`generation.ts` | 消耗汇总、计费余额、`ResponseClient` 与计量口径 |
| `prefix.ts`、`template.ts` | system 前缀装配、环境提示词三层覆盖、模板渲染 |
| `truncate.ts`、`markers.ts`、`blobs.ts` | 上下文压缩、结构记号、附件句柄(`log:` / `mem:`) |
| `config.ts`、`config-schema.ts` | `CORE_DEFAULTS`、深合并、配置项声明 |
| `instance-lock.ts`、`language.ts`、`secrets.ts` | 单实例锁、WebUI 语言、按名取密钥 |
| `log-context.ts`、`ipc-logger.ts`、`util.ts` | 日志关联字段、子进程日志回传、Logger 与 token 估算 |

## Core 类

构造时创建事件库、session、状态、定时器和日志，先调用 `persona.attach(core)`，再调用
`persona.declareSessions()`。声明中必须恰有一个同时设置 `receivesEvents` 和 `persistent`，否则抛错。
公开成员：`store`、`bus`、`session`、`state`、`timers`、`loop`、`llm`、`sessions`、`providers`、
`sessionDecls`;`spawnFork`、`resolveBlob` / `internBlobs`、`setWorldVisible`、`activeSpec` /
`activeProviderEntry`、`mountWorld` / `unmountWorld`、`start` / `stop`。
`CoreDeps.onWorldPush(worldId, type)` 在 World 经宿主推出事件时调用,装配层用它对照 World 的自描述。

`WorldHost.modelFacts` 每次调用按当前端点读取。`activeProvider` 为空或端点没有模型时 `accepts`
返回 false,`activeProvider` 指向不存在的端点时抛错。

Persona 通过 `CoreApi` 访问：`injectInternal` / `injectDeferred` / `injectExternal`、
`requestContextHandoff`、`spawnFork`、`sessionInfo`、`llm`、`timers`、`deliveryGate`、
`personaState` / `savePersonaState`、`toolsTagged`、`blob`、`log`。

## 总线与唤醒

`WakeBus` 提供 `preempt`(抢占)、`interrupt`(打断)、`flush`(清出)、`debounce`(分批)、
`piggyback`(搭车)五种触发模式。
`preempt` 与 `interrupt` 投递后通知主循环,取消范围由主循环裁决;`promote` 把排队项改为立即触发。
debounce 的计划投递时刻为 `min(首件时刻 + maxBatchAgeMs, max(首件时刻 + minBatchAgeMs,
末件时刻 + quietGapMs))`；计数达到 `maxBatchSize` 时立即投递。
计数包含外部即时事件与候选，不包含内部事件、延迟渲染项或 piggyback 项。
piggyback 只入队，随后续唤醒一起投递。

操作者的 `paused` 和 Persona 的 `DeliveryGate` 控制投递；操作者暂停的优先级更高。
`nextBatch()` 仅支持一个消费者，每次按 FIFO 顺序取走整批。`batching` 使用共享配置引用，
更新后的值在下一次入队时参与计算。

投递水位 `lastDeliveredCursor` 持久化，队列不持久化。重启时补投水位之后的外部事件,跳过有
`core.withdrawal` 撤回记录的事件；
已被候选处理结果引用的原始归档不重复投递。内部事件仅在当次运行投递。清空分片或跳过损坏行
留下的游标空位没有可投递内容，不阻止水位推进。

## 主循环

每次唤醒处理一批事件，可进行多轮模型调用。`SessionDecl.rounds()` 提供
`{ soft, hard, softHint?, hardHint? }`：到 soft 与 hard − 1 中较小的那一轮时将 `softHint` 追加到最后一条
工具回执(soft 不小于 hard 时提前到 hard 的前一轮，留一轮照着收尾)；到 hard 轮时将 `hardHint`
追加到这一轮最后一条工具回执，记录 warn 并结束本批。`softHint` 最晚在 hard − 1 轮，两段提示不会
落在同一轮；hard 轮调用了 `endsTurn` 工具时本批按自然结束收尾，不追加 `hardHint`。提示缺省或
返回 null 时回执不变；两段的措辞都由 Persona 提供，Core 只定追加的时机，不唤醒、不另起事件。
`endsTurn` 工具和自然结束共用结束处理；本批结束时尚未处理的事件
退回总线，进入下一批。WebUI 的前缀重载与清空 session 在批次边界执行：正在处理批次时等该批
结束，空闲时立即；并发请求复用同一事务。

模型服务回的 Response 是 `incomplete`(撞输出上限、内容过滤等)且没有工具调用时，这一轮也结束本批:
轮次记录的 `outcome` 是 `incomplete`,`onTurnEnded` 收到 `IncompleteTurnContext`
(`kind: 'response-incomplete'`、`responseId`、模型服务给的原因 `incompleteReason`,没给时为 null),不重发。
截断的回复里有完整的工具调用时照常执行并进入下一轮。incomplete 的 Response 落进 session 的每一项都在
`context.incompleteReason` 记下同一个原因。

`preempt` 取消尚未外化的模型轮,`interrupt` 取消模型轮(已外化的输出保留)或停止 `interruptible`
工具、跳过本轮尚未开始的调用。两者取消后在同一批内接收新事件并开始下一轮,被取消的轮计入轮数,
不调用 `onTurnEnded`;到达时没有可取消的轮,事件在下一次模型请求前送入。

一批正文归档后，Core 调用 `Persona.onDelivery` 并等待它返回的 Promise,不设期限。完成前
`injectInternal` 的内容排在这批的内部行末尾、外部正文之前;完成后的注入进入总线。

状态 0、429 或 5xx 的模型调用失败，可保留已记录的输出和工具回执，按 `ResubmitPolicy` 重试。
默认允许连续重试 2 次、每批最多 4 次，退避为 2 秒、10 秒；上下文超限、抢占、关机或轮数
达到硬上限时不重试。

`MainLoop.providerSwitched()` 在 `activeProvider` 换成另一个端点后由装配层调用。配置
`cancelRetryWaitOnProviderSwitch` 开着时,它取消当前模型请求的 `GenerateOptions.retryWaitSignal`:请求不再等待重试,
以上一次尝试的错误失败,走上面的 `ResubmitPolicy`;重新请求读取新的端点。已发出的请求不取消。

`MainLoop` 维护 `RunPhase`:`delivering`(写入一批事件,含等待 `onDelivery`)、`model`、`tools`、
`backoff`(带 `retryAt`)、`handoff`,其余时刻是 `idle`;一批的轮次结束即回到 `idle`,批末钩子在
`idle` 下运行。`running` 按开始顺序列出执行中的工具,含流式提前执行的调用。state 或 round 改变、
工具开始或结束时同步通知可见 World 的 `onRunPhase` 与 WebUI 的订阅,异常记 warn;`getStatus().phase`
返回当前值。模型请求失败后,到下一次成功之前的每个阶段都带 `failure`(连续失败次数、HTTP 状态、错误消息、
上游正文与最内层原因);不重试的失败直接回到 `idle`,原因从那时的 `failure` 读。暂停与投递闸门不进入 `RunPhase`,由 `paused`、`scheduleBlocked` 报告。

参数不是合法 JSON 时返回 `TOOL_FAILED_BAD_ARGS`，不执行工具；未知工具返回 `UNKNOWN_TOOL`；
handler 抛错，或返回值既不是字符串也不是带字符串 text 的对象，都转为失败回执。有 `outputTap` 时 `EagerDispatch` 可提前执行完整的工具调用，遵守
`barrierAfter` 顺序，并按 call id 配对结果。`barrierAfter` 工具之后同一条输出里的调用得到
`NOT_EXECUTED_BARRIER`；`streamsOutput` 的调用除外，在屏障工具之后照常按顺序执行，被跳过的回执末尾
用 `streamedPastBarrier` 列出这些工具名。回执超过 8000 字符时记录 warn。

## 上下文

`hardTokens = max(0, contextWindowOf(spec) − (spec.maxTokens ?? 0))`。
`contextWindowOf` 取 provider 探测值与手动 `contextWindow` 的较小者；两者均未知时不按窗口裁剪。
超过上限时，主循环在轮次边界结束本批，并在批末强制交接；上游报告输入超限时也请求交接。
上一批已按计数强制交接、之后计数检查仍越过同一上限时不交接,记一条 error,这个上限下不再按计数收束或强制交接;
计数检查回到上限内或上限改变时恢复。上游超限与手动交接不影响这条记录。

`Persona.onHandoff(snapshot, { hardTokens })` 返回 `{ tail, trim? }`。Core 重建 system 前缀，
按 `hardTokens − estimate(prefix) − estimate(tools)` 限制保留上下文，其中 prefix 包括 system 前缀和
Persona 的合成开头(`sessionHead()`)，tools 是随请求发出的工具表。Core 校验工具调用配对，并重置 session。
`sessionInfo().estTokens` 在上游还没报过计数时是请求内容加工具表的本地估算；`openingTokens` 是交接后
第一次有响应留在上下文里的那次请求的输入，只有交接重新开始计。
阶段预算与保留比例由 Persona 决定，模型配置来自当前 provider。

## 错误隔离

装配层将 World 构造失败限制在该 World。启动期 `start()` 抛错的 World 记 error、移出挂载表并带理由回到
未激活,经 `Persona.onWorldLifecycle` 报一次 `start-failed`,其余 World 照常启动,`enabled` 不变,下次启动再试;
运行期激活时 `start()` 抛错回滚 `enabled`,不报事件。
构建前缀或工具表时读取一个已挂载 World 的 `envPromptVars()` 或 `tools()` 抛错:Core 把它移出挂载表、
作废租约、限时 `stop()`,这次构建不含它,其余 World 照常;装配层带理由把槽位回到未激活,`enabled` 不变,
报一次 `failed`。恢复已有 session 时若工具读取失败而卸载 World,首个请求前重建 system 前缀,保留历史消息。
工具流水的 World 归属取自建工具表时读到的工具名。
`stop()` 失败或超时会记录结果并继续卸载。`onOpening`、`onDelivery`、`onBatchEnd`、`onTurnEnded`、`onIdle` 异常记录
warn；`onHandoff` 异常记录 error 并使用默认交接策略。其他钩子的异常由调用方处理。
读取 `webUi()` 失败时省略该 World 的环境段，继续构建前缀。主循环异常退出时记录 event 为 `loop-exit` 的 error
并停止定时器，进程不退出;宿主按这个 event 决定是否重启。启动器处理未捕获的进程异常并执行关机流程。

`instanceIsRunning(dataDir)` 只读检查实例锁对应进程是否存活，沿用锁接管时的陈旧记录判定(开机时刻、可执行文件名)，不获取或更改锁。
