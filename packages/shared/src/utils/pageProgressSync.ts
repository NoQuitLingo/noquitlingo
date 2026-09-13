import { focusManager, onlineManager } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  createPageProgressController,
  parsePageBookmark,
  type PageProgressStore,
} from "./pageProgress";

/** Synchronize existing pending bookmarks on admission/foreground/reconnect even
 * when no reader is mounted. No polling loop and no cache-clear ownership. */
export function bindPageProgressSync(
  cache: ClientReadCache,
  store: PageProgressStore,
  request: NavigationRequest,
) {
  let disposed = false;
  let generation = 0;
  let running = false;
  let rerun = false;
  const denied = new Set<string>();
  const active = new Set<ReturnType<typeof createPageProgressController>>();
  const run = async () => {
    if (disposed) return;
    if (running) {
      rerun = true;
      return;
    }
    const admission = cache.getAdmission();
    if (!admission.scope) return;
    running = true;
    const epoch = generation;
    const current = () =>
      !disposed && generation === epoch && cache.getAdmission() === admission;
    try {
      const keys = await store.keys();
      for (const key of keys) {
        if (!current()) break;
        if (denied.has(key)) continue;
        try {
          const row = parsePageBookmark(key, await store.read(key));
          if (!current() || !row?.pending || row.scope !== admission.scope)
            continue;
          const controller = createPageProgressController({
            identity: row,
            store,
            request,
            isCurrent: current,
          });
          active.add(controller);
          try {
            await controller.open();
            await controller.sync();
            if (
              controller.getSnapshot().denied ||
              controller.getSnapshot().revisionChanged
            )
              denied.add(key);
          } finally {
            controller.dispose();
            active.delete(controller);
          }
        } catch {
          /* Preserve business records. The relevant reader owns recovery UI. */
        }
      }
    } catch {
      /* Storage unavailable: leave pending bookmarks untouched. */
    } finally {
      running = false;
      if (rerun) {
        rerun = false;
        void run();
      }
    }
  };
  const scope = cache.subscribe((change) => {
    if (change.kind !== "scope") return;
    generation++;
    denied.clear();
    active.forEach((controller) => controller.dispose());
    active.clear();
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
    generation++;
    active.forEach((controller) => controller.dispose());
    scope();
    focus();
    online();
  };
}
