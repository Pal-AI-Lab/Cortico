import { describe, expect, it } from 'vitest';
import { CognitionScheduler } from '../../src/core/cognition-scheduler.ts';

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

describe('Persona cognition scheduling', () => {
  it.each([1, 2, 4])('bounds overlapping work at the supplied capacity %i', async capacity => {
    const queue = new CognitionScheduler(capacity);
    const hold = gate();
    let active = 0;
    let peak = 0;
    const jobs = Array.from({ length: 12 }, (_, i) => queue.run({ priority: 0 }, async () => {
      peak = Math.max(peak, ++active);
      await hold.wait;
      active--;
      return i;
    }));
    expect(queue.pending).toBe(jobs.length - capacity);
    hold.release();
    expect(await Promise.all(jobs)).toEqual(jobs.map((_, i) => i));
    expect(peak).toBe(capacity);
    expect(queue.running).toBe(0);
  });

  it('preserves FIFO ties and removes withdrawn work before admission', async () => {
    const queue = new CognitionScheduler(1);
    const hold = gate();
    const first = queue.run({ priority: 0 }, () => hold.wait);
    const order: string[] = [];
    const submit = (name: string, priority: number, signal?: AbortSignal) =>
      queue.run({ priority, signal }, async () => order.push(name));
    const controller = new AbortController();
    const jobs = [submit('A', 0), submit('B', 1), submit('C', 1)];
    const withdrawn = submit('D', 2, controller.signal);
    controller.abort();
    await expect(withdrawn).rejects.toBe(controller.signal.reason);
    await expect(submit('E', 3, controller.signal)).rejects.toBe(controller.signal.reason);
    hold.release();
    await Promise.all([first, ...jobs]);
    expect(order).toEqual(['B', 'C', 'A']);
  });

  it('holds a cancelled slot through cleanup and preempts only the lowest eligible priority', async () => {
    const queue = new CognitionScheduler(2);
    const hold = gate();
    const cleanup = gate();
    const order: string[] = [];
    const low = queue.run({ priority: 0, preemptible: true }, async ({ signal }) => {
      signal.addEventListener('abort', () => order.push('cancel'));
      await cleanup.wait;
      order.push('clean');
      return 'stale';
    });
    const other = queue.run({ priority: 1, preemptible: true }, () => hold.wait);
    const high = queue.run({ priority: 2 }, async () => order.push('start'));
    const last = queue.run({ priority: 1 }, async () => order.push('last'));
    expect(order).toEqual(['cancel']);
    expect(queue.running).toBe(2);
    cleanup.release();
    await expect(low).rejects.toMatchObject({ name: 'AbortError' });
    await high;
    hold.release();
    await Promise.all([other, last]);
    expect(order).toEqual(['cancel', 'clean', 'start', 'last']);
  });

  it('protects a committed task from priority cancellation while retaining caller cancellation', async () => {
    const queue = new CognitionScheduler(1);
    const controller = new AbortController();
    const hold = gate();
    const events: string[] = [];
    const job = queue.run({ priority: 0, preemptible: true, signal: controller.signal }, async ({ protect, signal }) => {
      protect();
      signal.addEventListener('abort', () => events.push('cancel'));
      await hold.wait;
    });
    const next = queue.run({ priority: 1 }, async () => events.push('next'));
    expect(events).toEqual([]);
    controller.abort();
    expect(events).toEqual(['cancel']);
    hold.release();
    await expect(job).rejects.toBe(controller.signal.reason);
    await next;
    expect(events).toEqual(['cancel', 'next']);
  });

  it('restores capacity after a synchronous failure and admits nested submissions in order', async () => {
    const queue = new CognitionScheduler(1);
    const order: number[] = [];
    const jobs: Promise<number>[] = [];
    const failed = queue.run({ priority: 1 }, () => {
      jobs.push(queue.run({ priority: 0 }, async () => order.push(0)));
      jobs.push(queue.run({ priority: 1 }, async () => order.push(1)));
      throw new Error('failure');
    });
    await expect(failed).rejects.toThrow('failure');
    await Promise.all(jobs);
    expect(order).toEqual([1, 0]);
    expect(queue.running).toBe(0);
  });
});
