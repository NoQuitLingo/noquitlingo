import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type {
  ReadingProgressSnapshot,
  ReadingProgressStorage,
} from "@lumoralingo/shared";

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
type TestWindow = Window & { pendingTest: Harness };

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
  await page.evaluate(
    async ({ modules, account }) => {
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
      (window as TestWindow).pendingTest = {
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
    await initialize(page);
    await initialize(peer);
    await page.evaluate(async (operation) => {
      const h = (window as TestWindow).pendingTest;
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
      .poll(() =>
        page.evaluate(() =>
          Boolean((window as TestWindow).pendingTest.observed),
        ),
      )
      .toBe(true);
    await peer.evaluate(() => {
      const h = (window as TestWindow).pendingTest;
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
    expect(
      await peer.evaluate(() =>
        Boolean((window as TestWindow).pendingTest.finished),
      ),
    ).toBe(false);
    await page.evaluate(() => (window as TestWindow).pendingTest.release!());
    await expect
      .poll(() =>
        peer.evaluate(() =>
          Boolean((window as TestWindow).pendingTest.finished),
        ),
      )
      .toBe(true);
    expect(
      await peer.evaluate(
        async () =>
          (await (window as TestWindow).pendingTest.read())?.request.anchor
            .index,
      ),
    ).toBe(19);
    expect(
      await page.evaluate(
        async () =>
          (await (window as TestWindow).pendingTest.read())?.replayBasis,
      ),
    ).toBeNull();
    await peer.close();
  });
}

test("an expired cross-tab lock retains its write-ahead receipt without late consolidation", async ({
  page,
  context,
}) => {
  const peer = await context.newPage();
  await initialize(page);
  await initialize(peer);
  await peer.clock.install();
  await page.evaluate(() => {
    const h = (window as TestWindow).pendingTest;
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
    .poll(() =>
      page.evaluate(() => Boolean((window as TestWindow).pendingTest.observed)),
    )
    .toBe(true);
  await peer.evaluate(() => {
    const h = (window as TestWindow).pendingTest;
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
    .poll(() => peer.evaluate(() => (window as TestWindow).pendingTest.error))
    .toBe("AbortError");
  await page.evaluate(() => (window as TestWindow).pendingTest.release!());
  expect(
    await peer.evaluate(
      async () => (await navigator.locks.query()).pending?.length,
    ),
  ).toBe(0);
  expect(
    await peer.evaluate(
      async () =>
        (await (window as TestWindow).pendingTest.read())?.request.anchor.index,
    ),
  ).toBe(12);
  expect(
    await peer.evaluate(() =>
      localStorage.getItem(
        (window as TestWindow).pendingTest.binding.pendingKey(
          "epub",
          "epub:book:1",
        ),
      ),
    ),
  ).toBeNull();
  await peer.close();
});

async function initializeReplayGroup(page: Page) {
  await page.evaluate(async (groupsPath) => {
    const groups = await import(/* @vite-ignore */ groupsPath);
    const h = (window as TestWindow).pendingTest;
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
  await initialize(page);
  await initializeReplayGroup(page);
  const partial = await page.evaluate(async () => {
    const h = (window as TestWindow).pendingTest;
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
      await h.replayGroup!();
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
  await initialize(page); // A new renderer/module instance, same browser storage.
  const recovered = await page.evaluate(async (groupsPath) => {
    const groups = await import(/* @vite-ignore */ groupsPath);
    const h = (window as TestWindow).pendingTest;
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
  await initialize(page);
  await initialize(peer);
  await initializeReplayGroup(page);
  await page.evaluate(() => {
    const h = (window as TestWindow).pendingTest;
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
    void h.replayGroup!()
      .then(() => {
        h.finished = true;
      })
      .catch((error: Error) => {
        h.error = error.message;
      });
  });
  await expect
    .poll(() =>
      page.evaluate(() => Boolean((window as TestWindow).pendingTest.observed)),
    )
    .toBe(true);
  await peer.evaluate(() => {
    const h = (window as TestWindow).pendingTest;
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
  await page.evaluate(() => (window as TestWindow).pendingTest.release!());
  await expect
    .poll(() =>
      peer.evaluate(() => Boolean((window as TestWindow).pendingTest.finished)),
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() => Boolean((window as TestWindow).pendingTest.finished)),
    )
    .toBe(true);
  const result = await peer.evaluate(async () => {
    const h = (window as TestWindow).pendingTest;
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
  await initialize(page);
  const result = await page.evaluate(async () => {
    const h = (window as TestWindow).pendingTest;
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
    await initialize(page, "http-lock", true);
    await initialize(peer, "http-lock", true);
    await page.evaluate(async () => {
      const h = (window as TestWindow).pendingTest;
      h.receipt = await h.write(8);
    });
    if (expire) await page.clock.install();
    await page.evaluate(() => {
      const h = (window as TestWindow).pendingTest;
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
          h.receipt!,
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
      .poll(() =>
        page.evaluate(() =>
          Boolean((window as TestWindow).pendingTest.observed),
        ),
      )
      .toBe(true);
    if (expire) await page.clock.fastForward(5_001);
    await peer.evaluate(() => {
      const h = (window as TestWindow).pendingTest;
      void h.write(19).then(() => {
        h.finished = true;
      });
    });
    if (expire) {
      // The peer can finish after IDB abort even though the expired JS callback
      // has not returned. Its later setItem must not borrow renewed authority.
      await expect
        .poll(() =>
          peer.evaluate(() =>
            Boolean((window as TestWindow).pendingTest.finished),
          ),
        )
        .toBe(true);
    } else {
      expect(
        await peer.evaluate(() =>
          Boolean((window as TestWindow).pendingTest.finished),
        ),
      ).toBe(false);
    }
    await page.evaluate(() => (window as TestWindow).pendingTest.release!());
    await expect
      .poll(() =>
        peer.evaluate(() =>
          Boolean((window as TestWindow).pendingTest.finished),
        ),
      )
      .toBe(true);
    if (expire)
      await expect
        .poll(() =>
          page.evaluate(() => (window as TestWindow).pendingTest.error),
        )
        .toBe("retired");
    const saved = await peer.evaluate(async () => {
      const value = await (window as TestWindow).pendingTest.read();
      return { index: value?.request.anchor.index, basis: value?.replayBasis };
    });
    expect(saved).toEqual({ index: 19, basis: null });
    await peer.close();
  });
}
