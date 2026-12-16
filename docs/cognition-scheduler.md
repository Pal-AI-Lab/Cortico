<!-- Owner: src/core/cognition-scheduler.ts -->

# Persona 的并发调度

Persona 可在实例中创建一个 `CognitionScheduler`，让共享同一资源的请求经过同一队列。
构造参数是调用方可用的并发数。框架没有默认队列，未提交给该实例的任务不计入容量。

```ts
import { CognitionScheduler } from 'cortico/core/cognition-scheduler.ts';

const queue = new CognitionScheduler(capacity);
const result = await queue.run({ priority, signal, preemptible: true }, async task => {
  const draft = await generate(task.signal);
  task.protect();
  return publish(draft, task.signal);
});
```

数值较大的 priority 先运行，同级先进先出。等待中的请求收到取消信号后退出队列。
容量用尽时，调度器优先取消允许抢占且优先级最低的运行任务，前提是等待者优先级更高。
每个正在退出的任务为等待者预留一个名额。取消是协作式的，工作函数退出后才释放容量，
即使函数忽略取消并返回，调用方也收不到过期结果。

任务默认不可抢占。允许抢占时，在提交副作用之前调用 `protect()`。
若已取消，它会抛出取消原因。此后更高优先级的任务只能等待，调用方仍可主动取消。
已发生的副作用无法回滚。

持续到达的高优先级请求可能让低优先级请求长期等待。队列不限制等待数，
Persona 负责控制请求来源和有效期。占用名额的任务若等待同一队列里的子任务，可能死锁。
