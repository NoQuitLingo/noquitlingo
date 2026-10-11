export class DictionaryWorkLimitError extends Error {
  constructor(readonly code: "cancelled" | "limit-exceeded") {
    super(code);
  }
}
type Waiting = {
  bytes: number;
  signal: AbortSignal;
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  abort: () => void;
};

/** One budget per host, never per lookup. Revoking a lease cannot create capacity.
 * The reservation owner releases only after its actual read/decode/owned transfer
 * ends, not when an observer stops waiting. Queued cancellation is immediate. */
export class DictionaryWorkBudget {
  private active = 0;
  private bytes = 0;
  private queue: Waiting[] = [];
  constructor(
    private readonly limits: {
      active: number;
      jobs: number;
      bytes: number;
    },
  ) {
    if (
      Object.values(limits).some((n) => !Number.isSafeInteger(n) || n < 1) ||
      limits.jobs < limits.active
    )
      throw new Error("invalid-request");
  }
  get usage() {
    return {
      active: this.active,
      queued: this.queue.length,
      bytes: this.bytes,
    };
  }
  acquire(signal: AbortSignal, bytes: number): Promise<() => void> {
    if (signal.aborted)
      return Promise.reject(new DictionaryWorkLimitError("cancelled"));
    if (
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      bytes > this.limits.bytes ||
      this.active + this.queue.length >= this.limits.jobs
    )
      return Promise.reject(new DictionaryWorkLimitError("limit-exceeded"));
    return new Promise((resolve, reject) => {
      const item: Waiting = {
        bytes,
        signal,
        resolve,
        reject,
        abort: () => {
          const index = this.queue.indexOf(item);
          if (index < 0) return; // A running owner retains its reservation.
          this.queue.splice(index, 1);
          signal.removeEventListener("abort", item.abort);
          reject(new DictionaryWorkLimitError("cancelled"));
          this.pump();
        },
      };
      this.queue.push(item);
      signal.addEventListener("abort", item.abort, { once: true });
      this.pump();
    });
  }
  private pump() {
    while (this.queue.length && this.active < this.limits.active) {
      const next = this.queue[0];
      if (this.bytes + next.bytes > this.limits.bytes) return;
      this.queue.shift();
      next.signal.removeEventListener("abort", next.abort);
      this.active++;
      this.bytes += next.bytes;
      let released = false;
      next.resolve(() => {
        if (released) return;
        released = true;
        this.active--;
        this.bytes -= next.bytes;
        this.pump();
      });
    }
  }
  /** Use only when work settles on physical completion (not an observer timeout).
   * Streaming responses instead hold acquire()'s reservation through stream close. */
  async run<T>(
    signal: AbortSignal,
    bytes: number,
    work: () => Promise<T>,
  ): Promise<T> {
    const release = await this.acquire(signal, bytes);
    try {
      if (signal.aborted) throw new DictionaryWorkLimitError("cancelled");
      const value = await work();
      if (signal.aborted) throw new DictionaryWorkLimitError("cancelled");
      return value;
    } finally {
      release();
    }
  }
}
