interface RuntimeResources {
  stop: (() => unknown | Promise<unknown>)[];
  destroy: () => unknown | Promise<unknown>;
  close: () => void;
  onError: (error: unknown) => void;
}

/** Owns event admission and resource ordering, without owning process signals. */
export class RuntimeLifecycle {
  private stopping = false;
  private readonly active = new Set<Promise<unknown>>();
  private shutdownPromise?: Promise<void>;
  exitCode: 0 | 1 = 0;

  constructor(private readonly resources: RuntimeResources) {}

  run<T>(task: () => T | Promise<T>): Promise<T | undefined> {
    if (this.stopping) return Promise.resolve(undefined);
    let resolve!: (value: T | PromiseLike<T>) => void, reject!: (error: unknown) => void;
    const work = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
    // Register before invoking synchronous callbacks: they may initiate shutdown themselves.
    const settled = work.then(() => {}, error => this.failure(error));
    this.active.add(settled);
    void settled.then(() => this.active.delete(settled));
    try { resolve(task()); } catch (error) { reject(error); }
    return work;
  }

  shutdown(failed = false): Promise<void> {
    if (failed) this.exitCode = 1;
    if (this.shutdownPromise) return this.shutdownPromise;
    this.stopping = true;
    // Install the shared promise before calling any stop hook, including reentrant ones.
    let finish!: () => void;
    this.shutdownPromise = new Promise(resolve => { finish = resolve; });
    void this.drain().then(finish);
    return this.shutdownPromise;
  }

  private failure(error: unknown): void {
    this.exitCode = 1;
    try { this.resources.onError(error); } catch { /* logging must not interrupt teardown */ }
  }

  private async drain(): Promise<void> {
    const stops = this.resources.stop.map(stop => {
      try { return Promise.resolve(stop()); }
      catch (error) { return Promise.reject(error); }
    });
    const settled = await Promise.allSettled([...stops, ...this.active]);
    for (const result of settled) if (result.status === "rejected") this.failure(result.reason);
    try { await this.resources.destroy(); } catch (error) { this.failure(error); }
    try { this.resources.close(); } catch (error) { this.failure(error); }
  }
}
