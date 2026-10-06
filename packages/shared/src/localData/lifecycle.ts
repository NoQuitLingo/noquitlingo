import { focusManager, onlineManager } from "@tanstack/react-query";
import { authService } from "@lumoralingo/api";
import type { LocalDataRuntime } from "./runtime";

/** Reuse the application's existing focus/connectivity owners. The sidecar is
 * still reachable without an internet interface; background preparation pauses. */
export function bindLocalDataLifecycle(runtime: LocalDataRuntime) {
  let previous: boolean | undefined;
  const update = () => {
    let loopback = false;
    try {
      loopback = ["127.0.0.1", "localhost", "[::1]"].includes(
        new URL(authService.getBaseUrl()).hostname,
      );
    } catch {
      /* No source admitted. */
    }
    const available =
      focusManager.isFocused() && (onlineManager.isOnline() || loopback);
    if (available === previous) return;
    previous = available;
    runtime.setAvailable(available);
  };
  const removers = [
    focusManager.subscribe(update),
    onlineManager.subscribe(update),
    runtime.subscribe(update),
  ];
  update();
  return () => removers.forEach((remove) => remove());
}
