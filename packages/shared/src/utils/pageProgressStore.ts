import {
  PAGE_PROGRESS_PREFIX,
  parsePageBookmark,
  type PageProgressStore,
} from "./pageProgress";

/** The critical read/compare/write body is synchronous. Native MMKV executes it
 * on its single JS owner; Web additionally acquires an origin-wide Web Lock. */
export function createPageProgressStore(options: {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  keys(): readonly string[];
  lock?<T>(key: string, operation: () => T): Promise<T>;
}): PageProgressStore {
  const validKey = (key: string) => {
    if (!key.startsWith(PAGE_PROGRESS_PREFIX) || key.length > 8192)
      throw new Error("Invalid bookmark key");
  };
  return {
    async read(key) {
      validKey(key);
      return options.getItem(key);
    },
    async compareAndSet(key, expected, next) {
      validKey(key);
      if (next.length > 16_384 || !parsePageBookmark(key, next))
        throw new Error("Invalid bookmark");
      const operation = () => {
        if (options.getItem(key) !== expected) return false;
        options.setItem(key, next);
        return true;
      };
      return options.lock ? options.lock(key, operation) : operation();
    },
    async keys() {
      return options
        .keys()
        .filter((key) => key.startsWith(PAGE_PROGRESS_PREFIX));
    },
  };
}
