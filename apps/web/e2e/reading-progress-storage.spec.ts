import { fileURLToPath } from "node:url";
import { expect, test, type JSHandle, type Page } from "@playwright/test";
import type {
  ReadingProgressSnapshot,
  ReadingProgressStorage,
} from "@noquitlingo/shared";

const moduleUrl = (relative: string) =>
  `/@fs/${fileURLToPath(new URL(relative, import.meta.url)).replaceAll("\\", "/")}`;
const modules = {
  outbox: moduleUrl(
    "../../../packages/shared/src/utils/readingProgressOutbox.ts",
  ),
  binding: moduleUrl(
    "../../../packages/shared/src/utils/readingProgressBinding.ts",
  ),
  identity: moduleUrl("../../../packages/shared/src/clientCache/identity.ts"),
  groups: moduleUrl(
    "../../../packages/shared/src/utils/readingProgressGroups.ts",
  ),
};
type Harness = {
  storage: ReadingProgressStorage;
  binding: ReturnType<
    typeof import("../../../packages/shared/src/utils/readingProgressBinding").createReadingProgressBinding
  >;
  outbox: typeof import("../../../packages/shared/src/utils/readingProgressOutbox");
  write: (index: number) => Promise<ReadingProgressSnapshot>;
  read: () => Promise<ReadingProgressSnapshot | null>;
  receipt?: ReadingProgressSnapshot;
  release?: () => void;
  observed?: boolean;
  finished?: boolean;
  error?: string;
  replayGroup?: () => Promise<unknown>;
};

function releasePending(h: Harness) {
  if (!h.release) throw new Error("No pending storage operation to release");
  h.release();
}

async function initialize(page: Page, account = "a", withoutWebLocks = false) {
  if (withoutWebLocks)
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "locks", {
        value: undefined,
        configurable: true,
      }),
    );
  await page.route("**/reading-pending-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Reading pending storage contract</title>",
    }),
  );
  await page.goto("/reading-pending-fixture");
  return page.evaluateHandle(
    async ({ modules, account }): Promise<Harness> => {
      const webPath = "/src/utils/webReadingProgressStorage.ts";
      const { getWebReadingProgressStorage } = await import(
        /* @vite-ignore */ webPath
      );
      const outbox = await import(/* @vite-ignore */ modules.outbox);
      const { createReadingProgressBinding } = await import(
        /* @vite-ignore */ modules.binding
      );
      const { createCacheScope } = await import(
        /* @vite-ignore */ modules.identity
      );
      const storage = getWebReadingProgressStorage();
      const binding = createReadingProgressBinding(
        createCacheScope("https://reader.test", account),
        () => true,
      );
      const sourceType = "epub",
        sourceId = "epub:book:1";
      return {
        storage,
        binding,
        outbox,
        write: (index) =>
          outbox.writeReadingProgressOutbox(storage, binding, {
            source_type: sourceType,
            source_id: sourceId,
            anchor: { kind: "sentence", index },
          }),
        read: () =>
          outbox.readReadingProgressOutbox(
            storage,
            binding,
            sourceType,
            sourceId,
          ),
      };
    },
    { modules, account },
  );
}

for (const operation of ["acknowledge", "prepare"] as const) {
  test(`cross-tab ${operation} cannot erase a newer pending write`, async ({
    page,
    context,
  }) => {
    const peer = await context.newPage();
    const primary = await initialize(page);
    const secondary = await initialize(peer);
    await primary.evaluate(async (h, operation) => {
      h.receipt = await h.write(8);
      if (operation === "acknowledge") {
        const remove = h.storage.removeReadingProgressIfEqual!;
        h.storage.removeReadingProgressIfEqual = async (key, raw) => {
          const result = await remove(key, raw);
          h.observed = true;
          await new Promise<void>((done) => {
            h.release = done;
          });
          h.storage.removeReadingProgressIfEqual = remove;
          return result;
        };
      } else {
        const read = h.storage.getItem;
        h.storage.getItem = async (key) => {
          const raw = await read(key);
          h.observed = true;
          await new Promise<void>((done) => {
            h.release = done;
          });
          h.storage.getItem = read;
          return raw;
        };
      }
      const work =
        operation === "acknowledge"
          ? h.outbox.acknowledgeReadingProgressOutbox(h.storage, h.receipt)
          : h.outbox.prepareReadingProgressReplay(
              h.storage,
              h.binding,
              h.receipt,
              {
                requested_source_id: "epub:book:1",
                source_type: "epub",
                source_id: "epub:book@u8:1",
                anchor: { kind: "sentence", index: 8 },
                total: 100,
                content_version: "a".repeat(64),
                progress_version: "b".repeat(64),
                progress: {
                  source_type: "epub",
                  source_id: "epub:book@u8:1",
                  anchor: null,
                  is_completed: false,
                },
              },
              new AbortController().signal,
            );
      void work.then(() => {
        h.finished = true;
      });
    }, operation);
    await expect
      .poll(() => primary.evaluate((h) => Boolean(h.observed)))
      .toBe(true);
    await secondary.evaluate((h) => {
      void h.write(19).then(() => {
        h.finished = true;
      });
    });
    await expect
      .poll(() =>
        peer.evaluate(async () => {
          const state = await navigator.locks.query();
          return state.pending?.filter((lock) =>
            lock.name?.startsWith("lumoralingo:reading-pending-lock:"),
          ).length;
        }),
      )
      .toBe(1);
    expect(await secondary.evaluate((h) => Boolean(h.finished))).toBe(false);
    await primary.evaluate(releasePending);
    await expect
      .poll(() => secondary.evaluate((h) => Boolean(h.finished)))
      .toBe(true);
    expect(
      await secondary.evaluate(
        async (h) => (await h.read())?.request.anchor.index,
      ),
    ).toBe(19);
    expect(
      await primary.evaluate(async (h) => (await h.read())?.replayBasis),
    ).toBeNull();
    await peer.close();
  });
}

test("an expired cross-tab lock retains its write-ahead receipt without late consolidation", async ({
  page,
  context,
}) => {
  const peer = await context.newPage();
  const primary = await initialize(page);
  const secondary = await initialize(peer);
  await peer.clock.install();
  await primary.evaluate((h) => {
    void navigator.locks.request(
      `lumoralingo:reading-pending-lock:${h.binding.pendingPrefix}`,
      async () => {
        h.observed = true;
        await new Promise<void>((done) => {
          h.release = done;
        });
      },
    );
  });
  await expect
    .poll(() => primary.evaluate((h) => Boolean(h.observed)))
    .toBe(true);
  await secondary.evaluate((h) => {
    void h.write(12).catch((error: Error) => {
      h.error = error.name;
    });
  });
  await expect
    .poll(() =>
      peer.evaluate(
        async () => (await navigator.locks.query()).pending?.length,
      ),
    )
    .toBe(1);
  await peer.clock.fastForward(5_001);
  await expect
    .poll(() => secondary.evaluate((h) => h.error))
    .toBe("AbortError");
  await primary.evaluate(releasePending);
  expect(
    await peer.evaluate(
      async () => (await navigator.locks.query()).pending?.length,
    ),
  ).toBe(0);
  expect(
    await secondary.evaluate(
      async (h) => (await h.read())?.request.anchor.index,
    ),
  ).toBe(12);
  expect(
    await secondary.evaluate((h) =>
      localStorage.getItem(h.binding.pendingKey("epub", "epub:book:1")),
    ),
  ).toBeNull();
  await peer.close();
});

async function initializeReplayGroup(primary: JSHandle<Harness>) {
  await primary.evaluate(async (h, groupsPath) => {
    const groups = await import(/* @vite-ignore */ groupsPath);
    await h.outbox.writeReadingProgressOutbox(h.storage, h.binding, {
      source_type: "epub",
      source_id: "epub:book@u2:4",
      anchor: { kind: "sentence", index: 70 },
    });
    await h.write(35);
    const plan = await groups.planReadingProgressReplay({
      storage: h.storage,
      binding: h.binding,
      sourceType: "epub",
      signal: new AbortController().signal,
      resolve: async (value: {
        source_id: string;
        anchor: { kind: string; index: number };
      }) => ({
        source_type: "epub",
        requested_source_id: value.source_id,
        source_id: "epub:book:1",
        anchor: {
          kind: "sentence",
          index: value.source_id === "epub:book@u2:4" ? 30 : value.anchor.index,
        },
        total: 100,
        content_version: "a".repeat(64),
        progress_version: "b".repeat(64),
        progress: {
          source_type: "epub",
          source_id: "epub:book:1",
          anchor: null,
          is_completed: false,
        },
      }),
    });
    h.replayGroup = () =>
      groups.replayReadingProgressGroup({
        storage: h.storage,
        binding: h.binding,
        plan,
        group: plan.groups[0],
        signal: new AbortController().signal,
        send: async () => ({
          source_type: "epub",
          source_id: "epub:book:1",
          anchor: { kind: "sentence", index: 35 },
        }),
      });
  }, modules.groups);
}

test("a grouped confirmation recovers after renderer reload between alias removals", async ({
  page,
}) => {
  const primary = await initialize(page);
  await initializeReplayGroup(primary);
  const partial = await primary.evaluate(async (h) => {
    if (!h.replayGroup) throw new Error("Replay group not initialized");
    const remove = h.storage.removeReadingProgressIfEqual!;
    h.storage.removeReadingProgressIfEqual = async (key, raw) => {
      const result = await remove(key, raw);
      h.storage.removeReadingProgressIfEqual = remove;
      if (result)
        throw new Error("simulated renderer stop after first cleanup");
      return result;
    };
    let stopped = false;
    try {
      await h.replayGroup();
    } catch {
      stopped = true;
    }
    const keys = await h.storage.readReadingProgressKeys!();
    return {
      stopped,
      confirmations: keys.filter((key) =>
        key.includes("content-progress-confirmed"),
      ).length,
      pending: keys.filter((key) => key.startsWith(h.binding.pendingPrefix))
        .length,
    };
  });
  expect(partial).toEqual({ stopped: true, confirmations: 1, pending: 1 });
  const reloaded = await initialize(page); // A new renderer/module instance, same browser storage.
  const recovered = await reloaded.evaluate(async (h, groupsPath) => {
    const groups = await import(/* @vite-ignore */ groupsPath);
    let requests = 0;
    const plan = await groups.planReadingProgressReplay({
      storage: h.storage,
      binding: h.binding,
      sourceType: "epub",
      signal: new AbortController().signal,
      resolve: async () => {
        requests++;
        throw new Error("recovery must not request another server basis");
      },
    });
    return {
      groups: plan.groups.length,
      keys: await h.storage.readReadingProgressKeys!(),
      requests,
    };
  }, modules.groups);
  expect(recovered).toEqual({ groups: 0, keys: [], requests: 0 });
});

test("a peer stages a newer canonical cursor during grouped cleanup and keeps it", async ({
  page,
  context,
}) => {
  const peer = await context.newPage();
  const primary = await initialize(page);
  const secondary = await initialize(peer);
  await initializeReplayGroup(primary);
  await primary.evaluate((h) => {
    if (!h.replayGroup) throw new Error("Replay group not initialized");
    const remove = h.storage.removeReadingProgressIfEqual!;
    h.storage.removeReadingProgressIfEqual = async (key, raw) => {
      const result = await remove(key, raw);
      h.storage.removeReadingProgressIfEqual = remove;
      h.observed = true;
      await new Promise<void>((done) => {
        h.release = done;
      });
      return result;
    };
    void h
      .replayGroup()
      .then(() => {
        h.finished = true;
      })
      .catch((error: Error) => {
        h.error = error.message;
      });
  });
  await expect
    .poll(() => primary.evaluate((h) => Boolean(h.observed)))
    .toBe(true);
  await secondary.evaluate((h) => {
    void h.write(42).then(() => {
      h.finished = true;
    });
  });
  await expect
    .poll(() =>
      peer.evaluate(
        async () => (await navigator.locks.query()).pending?.length,
      ),
    )
    .toBe(1);
  await primary.evaluate(releasePending);
  await expect
    .poll(() => secondary.evaluate((h) => Boolean(h.finished)))
    .toBe(true);
  await expect
    .poll(() => primary.evaluate((h) => Boolean(h.finished)))
    .toBe(true);
  const result = await secondary.evaluate(async (h) => {
    return {
      index: (await h.read())?.request.anchor.index,
      keys: await h.storage.readReadingProgressKeys!(),
    };
  });
  expect(result.index).toBe(42);
  expect(result.keys).toHaveLength(1);
  expect(result.keys[0]).not.toContain("content-progress-confirmed");
  await peer.close();
});

test("without Web Locks or IndexedDB, pending persists but conditional replay and acknowledgement retain data", async ({
  page,
}) => {
  const primary = await initialize(page);
  const result = await primary.evaluate(async (h) => {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(window, "indexedDB", {
      configurable: true,
      value: undefined,
    });
    const receipt = await h.write(7);
    const acknowledged = await h.outbox.acknowledgeReadingProgressOutbox(
      h.storage,
      receipt,
    );
    let refused = false;
    try {
      await h.outbox.prepareReadingProgressReplay(
        h.storage,
        h.binding,
        receipt,
        {
          requested_source_id: "epub:book:1",
          source_type: "epub",
          source_id: "epub:book@u8:1",
          anchor: { kind: "sentence", index: 7 },
          total: 100,
          content_version: "a".repeat(64),
          progress_version: "b".repeat(64),
          progress: {
            source_type: "epub",
            source_id: "epub:book@u8:1",
            anchor: null,
            is_completed: false,
          },
        },
        new AbortController().signal,
      );
    } catch {
      refused = true;
    }
    return {
      acknowledged,
      refused,
      unchanged: (await h.read())?.raw === receipt.raw,
      keys: await h.storage.readReadingProgressKeys!(),
    };
  });
  expect(result.acknowledged).toBe(false);
  expect(result.refused).toBe(true);
  expect(result.unchanged).toBe(true);
  expect(result.keys).toHaveLength(1);
});

for (const expire of [false, true]) {
  test(`IndexedDB lock ${expire ? "expiry fences" : "serializes"} an HTTP-origin Reading preparation`, async ({
    page,
    context,
  }) => {
    const peer = await context.newPage();
    const primary = await initialize(page, "http-lock", true);
    const secondary = await initialize(peer, "http-lock", true);
    await primary.evaluate(async (h) => {
      h.receipt = await h.write(8);
    });
    if (expire) await page.clock.install();
    await primary.evaluate((h) => {
      if (!h.receipt) throw new Error("Pending receipt not initialized");
      const get = h.storage.getItem;
      h.storage.getItem = async (key) => {
        const raw = await get(key);
        h.observed = true;
        await new Promise<void>((done) => {
          h.release = done;
        });
        h.storage.getItem = get;
        return raw;
      };
      void h.outbox
        .prepareReadingProgressReplay(
          h.storage,
          h.binding,
          h.receipt,
          {
            requested_source_id: "epub:book:1",
            source_type: "epub",
            source_id: "epub:book:1",
            anchor: { kind: "sentence", index: 8 },
            total: 100,
            content_version: "a".repeat(64),
            progress_version: "b".repeat(64),
            progress: {
              source_type: "epub",
              source_id: "epub:book:1",
              anchor: null,
              updated_at: null,
              is_completed: false,
            },
          },
          new AbortController().signal,
        )
        .then(
          () => {
            h.finished = true;
          },
          () => {
            h.error = "retired";
          },
        );
    });
    await expect
      .poll(() => primary.evaluate((h) => Boolean(h.observed)))
      .toBe(true);
    if (expire) await page.clock.fastForward(5_001);
    await secondary.evaluate((h) => {
      void h.write(19).then(() => {
        h.finished = true;
      });
    });
    if (expire) {
      // The peer can finish after IDB abort even though the expired JS callback
      // has not returned. Its later setItem must not borrow renewed authority.
      await expect
        .poll(() => secondary.evaluate((h) => Boolean(h.finished)))
        .toBe(true);
    } else {
      expect(await secondary.evaluate((h) => Boolean(h.finished))).toBe(false);
    }
    await primary.evaluate(releasePending);
    await expect
      .poll(() => secondary.evaluate((h) => Boolean(h.finished)))
      .toBe(true);
    if (expire)
      await expect.poll(() => primary.evaluate((h) => h.error)).toBe("retired");
    const saved = await secondary.evaluate(async (h) => {
      const value = await h.read();
      return { index: value?.request.anchor.index, basis: value?.replayBasis };
    });
    expect(saved).toEqual({ index: 19, basis: null });
    await peer.close();
  });
}
