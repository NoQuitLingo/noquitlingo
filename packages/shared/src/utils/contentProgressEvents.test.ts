import { describe, expect, it, vi } from "vitest";

import {
  notifyContentProgressChanged,
  subscribeContentProgressChanged,
} from "./contentProgressEvents";

describe("contentProgressEvents", () => {
  it("notifies subscribers and stops after unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeContentProgressChanged(listener);

    notifyContentProgressChanged({
      sourceType: "podcast",
      contentId: "42",
      status: "finished",
      origin: "web",
    });
    unsubscribe();
    notifyContentProgressChanged({
      sourceType: "podcast",
      contentId: "43",
      status: "finished",
      origin: "web",
    });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({
      sourceType: "podcast",
      contentId: "42",
      status: "finished",
      origin: "web",
    });
  });
});
