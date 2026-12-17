<!-- Owner: src/core/types.ts (CognitionHost, PersonaCognition, CoreApi), tests/core/cognition.test.ts -->

# 同一 World 的两个并发请求

一个 World 已有一段公开记录，同时要处理当前的候选项。摘要可以稍后返回。
本例让两个请求各自创建一次临时 fork，用同一条 session 声明统计用量。
两个请求独立结束，摘要没有操作工具。

## 单轮生成与工具循环

只需单轮无工具推理时，Persona 可以直接使用已有的模型客户端。例如，
`api.llm.respond(request, { signal, onEvent })` 允许调用方撤回生成并观察流事件。
信号和回调由 Persona 在本进程创建。进程间只传请求数据与最终结果。
World 无法通过这次调用直接中断模型或接收中间事件。

下面两个请求都使用已声明的 fork，便于查看同一声明下的在途实例数。
其中一个请求允许使用工具，工具回执与后续轮次交由 Core 管理。

## Persona 侧

在 `declareSessions()` 中注册临时 session，令 `persistent` 和 `receivesEvents` 均为
`false`。下面的函数接收该声明的 id 和 `attach` 提供的 CoreApi。

```ts
import type { CoreApi, PersonaCognition } from 'cortico/core/types.ts';
import { message } from 'cortico/protocol/open-responses/context.ts';

function cognition(api: CoreApi, id: string): PersonaCognition {
  return {
    async request(req, ctx) {
      const text = await api.spawnFork({
        id,
        messages: [message('user', req.brief)],
        tools: ctx.tools,
      });
      return { text };
    },
  };
}
```

每次只带本次输入和 Core 校验过的工具。即使声明带有默认工具，显式传入空数组也会覆盖它们。
Persona 仍须自行判断请求能否受理、哪些资料可用，以及能否把结果交给请求方。

## World 侧

```ts
import type { CognitionHost, CognitionResult } from 'cortico/core/types.ts';

function submitPair(host: CognitionHost, publicRecord: string, options: string, toolName: string) {
  const summary: Promise<CognitionResult> = host.request({ brief: publicRecord });
  const choice = host.request({ brief: options, tools: [toolName] });
  return { summary, choice };
}
```

调用前检查 `WorldHost.cognition` 是否存在，`toolName` 必须属于请求方 World。
两个 Promise 分别处理 `text` 与 `error`。需要立即消费选择时，只等待 `choice`，
另行处理 `summary`。提交外部操作前，World 仍需复核状态与授权。摘要只使用可公开的输入。

## 可复现实验

运行 `pnpm test tests/core/cognition.test.ts`。测试让模型在摘要请求内等待放行，
再提交另一个请求。检查两个请求实际收到的消息和工具，并在放行前等待选择返回。
在途 fork 数应依次为 2、1、0。若实现串行等待摘要，选择将无法在放行前返回。

这里观测的是任务能否重叠及权限是否隔离。模型由脚本驱动，未测量服务端并行度、
首字延迟或吞吐量。该例只提交一对请求，持续到达的输入还需要 Persona 控制受理数量。
