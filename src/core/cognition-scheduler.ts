/** A Persona owns the queue and assigns priorities. A task holds capacity until its promise settles. */
export interface CognitionTaskOptions {
  priority: number;
  signal?: AbortSignal;
  /** Allow a higher priority request to cancel this task until protect() is called. */
  preemptible?: boolean;
}

export interface CognitionTaskContext {
  signal: AbortSignal;
  /** Prevent priority cancellation before committing an effect. Caller cancellation still applies. */
  protect(): void;
}

interface Task {
  priority: number;
  signal: AbortSignal;
  preemptible: boolean;
  controller: AbortController;
  start(): void;
}

export class CognitionScheduler {
  private readonly active = new Set<Task>();
  private readonly waiting: Task[] = [];
  private draining = false;

  constructor(readonly capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('Expected a positive integer capacity');
  }

  get running(): number { return this.active.size; }
  get pending(): number { return this.waiting.length; }

  async run<T>(options: CognitionTaskOptions, work: (ctx: CognitionTaskContext) => Promise<T>): Promise<T> {
    const { priority, signal: parent } = options;
    if (!Number.isFinite(priority)) throw new RangeError('Expected a finite priority');
    parent?.throwIfAborted();
    const controller = new AbortController();
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    return new Promise<T>((resolve, reject) => {
      const cancel = () => {
        this.waiting.splice(this.waiting.indexOf(task), 1);
        reject(signal.reason);
      };
      const task: Task = {
        priority, controller, signal, preemptible: options.preemptible === true,
        start: () => {
          signal.removeEventListener('abort', cancel);
          this.active.add(task);
          const protect = () => {
            signal.throwIfAborted();
            task.preemptible = false;
          };
          const execute = async () => {
            try {
              signal.throwIfAborted();
              const result = await work({ signal, protect });
              signal.throwIfAborted();
              resolve(result);
            } catch (err) {
              reject(err);
            } finally {
              this.active.delete(task);
              this.drain();
            }
          };
          void execute();
        },
      };
      signal.addEventListener('abort', cancel, { once: true });
      const index = this.waiting.findIndex(other => other.priority < priority);
      this.waiting.splice(index < 0 ? this.waiting.length : index, 0, task);
      this.drain();
    });
  }

  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.waiting.length && this.active.size < this.capacity) this.waiting.shift()!.start();
      // Each cancellation already in progress supplies one future slot.
      while (this.waiting.length) {
        let retiring = 0;
        let candidate: Task | undefined;
        for (const task of this.active) {
          if (task.signal.aborted) retiring++;
          else if (task.preemptible && (!candidate || task.priority < candidate.priority)) candidate = task;
        }
        const next = this.waiting[retiring];
        if (!next || !candidate || candidate.priority >= next.priority) break;
        candidate.controller.abort();
      }
    } finally {
      this.draining = false;
    }
  }
}
