import type { Logger } from './log.js';
import type { Job } from './types.js';

/** Uruchamia zadania cykliczne. Następny przebieg czeka na koniec poprzedniego, więc zadania się nie nakładają. */
export class JobRunner {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly running = new Set<Promise<void>>();
  private stopped = false;

  constructor(
    private readonly jobs: readonly Job[],
    private readonly log: Logger,
  ) {}

  start(): void {
    for (const job of this.jobs) this.schedule(job, Math.min(job.everyMs, 10_000));
  }

  private schedule(job: Job, delay: number): void {
    if (this.stopped) return;
    this.timers.set(
      job.name,
      setTimeout(() => {
        const run = this.runOnce(job).finally(() => {
          this.running.delete(run);
          this.schedule(job, job.everyMs);
        });
        this.running.add(run);
      }, delay),
    );
  }

  private async runOnce(job: Job): Promise<void> {
    try {
      await job.run();
    } catch (err) {
      this.log.error({ err, job: job.name }, 'Błąd zadania cyklicznego');
    }
  }

  /** Nie zaczyna nowych zadań i czeka na te, które już trwają. */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    await Promise.all(this.running);
  }
}
