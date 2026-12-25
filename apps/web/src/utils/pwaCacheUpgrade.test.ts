// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

describe("PWA legacy cache retirement", () => {
  it("removes only the three application-owned implicit namespaces", async () => {
    const retained = new Set([
      "podcast-api-cache",
      "images-cache",
      "podcast-audio-cache",
      "podcast-audio-cache::account-a",
      "podcast-audio-cache::account-b",
      "other-app-cache",
      "noquitlingo-client-media-v1",
    ]);
    const remove = vi.fn(async (name: string) => retained.delete(name));
    let activate!: (event: {
      waitUntil: (task: Promise<unknown>) => void;
    }) => void;
    runInNewContext(
      readFileSync(
        new URL("../../public/client-cache-upgrade.js", import.meta.url),
        "utf8",
      ),
      {
        self: {
          addEventListener: (name: string, handler: typeof activate) => {
            expect(name).toBe("activate");
            activate = handler;
          },
        },
        caches: { delete: remove },
      },
    );
    let done!: Promise<unknown>;
    activate({
      waitUntil: (task) => {
        done = task;
      },
    });
    await done;
    expect(remove).toHaveBeenCalledTimes(3);
    expect([...retained]).toEqual([
      "podcast-audio-cache::account-a",
      "podcast-audio-cache::account-b",
      "other-app-cache",
      "noquitlingo-client-media-v1",
    ]);
  });
});
