/** Kolejka na klucz: zadania o tym samym kluczu idą po kolei, a różne klucze sobie nie przeszkadzają. */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const current = previous.then(task, task);
    // Błąd zadania trafia do tego, kto je zlecił. Następne w kolejce ma ruszyć mimo to.
    const tail = current.catch(() => undefined);
    this.tails.set(key, tail);
    try {
      return await current;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

/** Liczy zadania w toku, żeby przy wyłączaniu dokończyć zaczęte akcje i dopiero wtedy zamknąć bazę. */
export class InFlight {
  private readonly tasks = new Set<Promise<unknown>>();

  track(task: Promise<unknown>): void {
    const settled: Promise<unknown> = task.then(
      () => this.tasks.delete(settled),
      () => this.tasks.delete(settled),
    );
    this.tasks.add(settled);
  }

  async idle(): Promise<void> {
    while (this.tasks.size) await Promise.all(this.tasks);
  }
}
