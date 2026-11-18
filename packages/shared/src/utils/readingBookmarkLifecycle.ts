import { focusManager, onlineManager } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { createReadingProgressBinding } from "./readingProgressBinding";
import {
  withReadingProgressStore,
  type ReadingProgressStorage,
} from "./readingProgressOutbox";
import {
  parseReadingBookmark,
  readingBookmarkKey,
  type ReadingBookmarkIdentity,
} from "./readingBookmarkStore";
import {
  syncReadingBookmark,
  type ReadingBookmarkTransport,
} from "./readingBookmarkSync";

const changes = new Set<(scope: string) => void>();
export function requestReadingBookmarkSync(scope: string) {
  changes.forEach((listener) => listener(scope));
}
/** Business owner outlives the route. Admission, local writes, foreground and
 * reconnect drain pending bookmarks without depending on a mounted reader. */
export function bindReadingBookmarkSync(
  cache: ClientReadCache,
  storage: ReadingProgressStorage,
  transport?: ReadingBookmarkTransport,
) {
  let disposed = false,
    running = false,
    rerun = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  const run = async () => {
    if (disposed) return;
    if (running) {
      rerun = true;
      return;
    }
    const admission = cache.getAdmission();
    if (!admission.scope || !storage.readReadingProgressKeys) return;
    const controller = new AbortController();
    active = controller;
    const current = () =>
      !disposed &&
      !controller.signal.aborted &&
      cache.getAdmission() === admission;
    const binding = createReadingProgressBinding(admission.scope, current);
    running = true;
    try {
      const prefix = binding.pendingPrefix.replace(
        ":content-progress-pending:v1:",
        ":reading-bookmark:v1:",
      );
      const keys = await storage.readReadingProgressKeys();
      for (const key of keys) {
        if (!current()) break;
        if (!key.startsWith(prefix)) continue;
        try {
          const bookmark = await withReadingProgressStore(
            storage,
            binding,
            controller.signal,
            async (check) => {
              const raw = await storage.getItem(key);
              check();
              if (!raw) return null;
              const identity = (
                JSON.parse(raw) as { identity: ReadingBookmarkIdentity }
              ).identity;
              if (readingBookmarkKey(binding, identity) !== key) return null;
              return parseReadingBookmark(key, raw, identity);
            },
          );
          if (!current() || !bookmark?.value.pending || bookmark.value.conflict)
            continue;
          await syncReadingBookmark(
            {
              storage,
              binding,
              identity: bookmark.value.identity,
              signal: controller.signal,
            },
            transport,
          );
        } catch {
          // Retain every business row. The matching reader owns actionable
          // storage/access/conflict recovery; background failures stay quiet.
        }
      }
    } catch {
      /* Storage failure must not clear pending intent. */
    } finally {
      if (active === controller) active = undefined;
      running = false;
      if (rerun) {
        rerun = false;
        void run();
      }
    }
  };
  const changed = (scope: string) => {
    if (disposed || cache.getScope() !== scope || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, 750);
  };
  changes.add(changed);
  const scope = cache.subscribe((change) => {
    if (change.kind !== "scope") return;
    active?.abort();
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    void run();
  });
  const focus = focusManager.subscribe((focused) => {
    if (focused) void run();
  });
  const online = onlineManager.subscribe((connected) => {
    if (connected) void run();
  });
  void run();
  return () => {
    disposed = true;
    active?.abort();
    if (timer) clearTimeout(timer);
    changes.delete(changed);
    scope();
    focus();
    online();
  };
}
