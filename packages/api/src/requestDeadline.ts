export class RequestTimeoutError extends Error {
  readonly code = "network.timeout";
  constructor() {
    super("Request timed out");
    this.name = "RequestTimeoutError";
  }
}

/** Bounds the entire operation (including body parsing), even for a stalled adapter. */
export async function runWithRequestDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parent?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  let reject!: (error: Error) => void;
  const interrupted = new Promise<never>((_resolve, fail) => {
    reject = fail;
  });
  const abort = () => {
    const error = new Error("Request aborted");
    error.name = "AbortError";
    reject(error);
    controller.abort();
  };
  const timer = setTimeout(() => {
    reject(new RequestTimeoutError());
    controller.abort();
  }, timeoutMs);
  parent?.addEventListener("abort", abort, { once: true });
  try {
    if (parent?.aborted) {
      abort();
      return await interrupted;
    }
    return await Promise.race([work(controller.signal), interrupted]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", abort);
  }
}
