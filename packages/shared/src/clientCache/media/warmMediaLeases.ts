import type { MediaReadResult } from "./mediaReadCache";

const MAX_ENTRIES = 64;
const MAX_BYTES = 16 * 1024 * 1024;
const KEEP_MS = 5 * 60 * 1000;

type Entry = {
  key: string;
  result: MediaReadResult;
  expiresAt: number;
  acquire(): MediaReadResult;
  release(): void;
};

/** A small hot tier of already-admitted local files, not another persistent
 * store. Descriptors are credential-free; the owning MediaReadCache scopes and
 * invalidates these leases even while every view is unmounted. */
export class WarmMediaLeases {
  private entries = new Map<string, Entry>();
  private bytes = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private displayMs: number,
    private now: () => number = Date.now,
  ) {}

  peek(descriptor: string): Entry | undefined {
    const entry = this.entries.get(descriptor);
    return entry && entry.expiresAt > this.now() ? entry : undefined;
  }

  acquire(descriptor: string): MediaReadResult | undefined {
    const entry = this.peek(descriptor);
    if (!entry) return undefined;
    this.entries.delete(descriptor);
    this.entries.set(descriptor, entry);
    return entry.acquire();
  }

  /** Takes ownership of the incoming lease and returns a separate view lease. */
  remember(
    descriptor: string,
    key: string,
    result: MediaReadResult,
  ): MediaReadResult {
    if (result.transient) {
      this.remove(descriptor);
      return result;
    }
    const existing = this.peek(descriptor);
    if (
      result.file &&
      existing &&
      existing.result.updatedAt === result.updatedAt &&
      (result.source === "disk" ||
        result.file.uri === existing.result.file?.uri)
    ) {
      result.file.release();
      return existing.acquire();
    }
    this.remove(descriptor);
    const file = result.file;
    const expiresAt = Math.min(
      this.now() + KEEP_MS,
      result.updatedAt + this.displayMs,
    );
    if (!file || file.bytes > MAX_BYTES || expiresAt <= this.now())
      return result;
    let references = 1;
    const release = () => {
      if (--references === 0) file.release();
    };
    const entry: Entry = {
      key,
      result,
      expiresAt,
      release,
      acquire() {
        references++;
        let released = false;
        return {
          ...result,
          file: {
            ...file,
            release() {
              if (!released) {
                released = true;
                release();
              }
            },
          },
        };
      },
    };
    this.entries.set(descriptor, entry);
    this.bytes += file.bytes;
    while (this.entries.size > MAX_ENTRIES || this.bytes > MAX_BYTES)
      this.remove(this.entries.keys().next().value!);
    this.scheduleExpiry();
    return entry.acquire();
  }

  remove(descriptor: string) {
    const entry = this.entries.get(descriptor);
    if (!entry) return;
    this.entries.delete(descriptor);
    this.bytes -= entry.result.file!.bytes;
    entry.release();
    if (!this.entries.size) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  clear(key?: string) {
    for (const [descriptor, entry] of this.entries)
      if (!key || entry.key === key) this.remove(descriptor);
  }

  private scheduleExpiry() {
    clearTimeout(this.timer);
    if (!this.entries.size) return;
    const deadline = Math.min(
      ...Array.from(this.entries.values(), (entry) => entry.expiresAt),
    );
    this.timer = setTimeout(
      () => {
        for (const [descriptor, entry] of this.entries)
          if (entry.expiresAt <= this.now()) this.remove(descriptor);
        this.scheduleExpiry();
      },
      Math.max(0, deadline - this.now()),
    );
    // Node tooling must not stay alive just to retain disposable image leases.
    (this.timer as { unref?: () => void }).unref?.();
  }
}
