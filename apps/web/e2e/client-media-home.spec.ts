import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pGQAAAAASUVORK5CYII=",
  "base64",
);
const asset = "/api/content/asset";
const bookTitle = "Cached Cover Book";
const coverSlot = [
  `button[aria-label="${bookTitle}"]:not([aria-hidden="true"]) .cover-loading-boundary`,
  `button[aria-label="Open ${bookTitle} details"] .source-shelf-cover`,
].join(", ");
const summary = {
  schema_version: "1.0",
  collections: {
    reading: {
      count: 1,
      previews: [
        {
          id: "epub:cached-book",
          source_type: "epub",
          item_id: "cached-book",
          title: bookTitle,
          subtitle: "Local EPUB Library",
          thumbnail_url: `${asset}?source_id=epub%3Acached-book&path=cover.png`,
        },
      ],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
};

async function ageImages(page: Page) {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("lumoralingo-client-media-index");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("entries", "readwrite");
      const cursor = tx.objectStore("entries").openCursor();
      cursor.onsuccess = () => {
        const value = cursor.result;
        if (!value) return;
        value.update({
          ...value.value,
          validatedAt: Date.now() - 25 * 60 * 60_000,
        });
        value.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
}

for (const validation of [
  "denied",
  "unchanged-200",
  "not-modified-304",
] as const)
  test(`home cover restores across restart and preserves display through ${validation}`, async ({
    page,
    context,
  }) => {
    await installAuthenticatedSession(page);
    let runtimeModuleUrl = "";
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/src/lib/webClientCache.ts")
        runtimeModuleUrl = request.url();
    });
    let refreshing = false;
    const freshReads: (string | undefined)[] = [];
    const ownerRevalidations: (string | undefined)[] = [];
    const peerReads: (string | undefined)[] = [];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let finishPeer!: () => void;
    const peerPending = new Promise<void>((resolve) => {
      finishPeer = resolve;
    });
    const handler: Parameters<typeof installStrictApiMock>[2] = async (
      route,
      url,
    ) => {
      if (url.pathname === asset) {
        const request = route.request();
        const owner = request.frame().page() === page;
        const validator = request.headers()["if-none-match"];
        if (!refreshing) freshReads.push(validator);
        else if (owner) ownerRevalidations.push(validator);
        else peerReads.push(validator);
        if (refreshing) {
          if (validation === "denied" && !owner) {
            // The peer must withdraw on the owner's denial, not its own 403.
            await peerPending;
            await route.abort();
            return true;
          }
          await pending;
          if (validation === "denied")
            await route.fulfill({ status: 403, json: { detail: "Forbidden" } });
          else if (validation === "not-modified-304")
            await route.fulfill({
              status: 304,
              headers: { ETag: '"cover-v1"' },
            });
          else
            await route.fulfill({
              status: 200,
              body: png,
              contentType: "image/png",
              headers: { ETag: '"cover-v1"' },
            });
        } else {
          await route.fulfill({
            status: 200,
            body: png,
            contentType: "image/png",
            headers: { ETag: '"cover-v1"' },
          });
        }
        return true;
      }
      if (url.pathname === "/api/dictionary/sources") {
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (url.pathname === "/api/dictionary/local-imports/capabilities") {
        await route.fulfill({
          json: {
            available: false,
            reason: "disabled",
            source_roots: [],
            work_dir: null,
            work_dir_writable: false,
            max_concurrent_jobs: 0,
          },
        });
        return true;
      }
      if (url.pathname === "/api/settings/wordbooks") {
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (url.pathname === "/api/content/local-source-library") {
        const limit = Number(url.searchParams.get("items_limit") ?? 0);
        await route.fulfill({
          json: {
            schema_version: "1.0",
            sources: [
              {
                source_db_id: 1,
                source_id: "builtin:reading:local",
                source_type: "reading",
                title: "Reading Fixture",
                item_count: 1,
                items_limit: limit,
                items_offset: 0,
                has_more_items: false,
                library_collections: [],
                classification_status: {
                  status: "completed",
                  pending_item_count: 0,
                },
                items: limit
                  ? [
                      {
                        item_db_id: 1,
                        item_id: "cached-book",
                        title: bookTitle,
                        item_type: "epub",
                        index_status: "indexed",
                        mode_capabilities: { reading: "native" },
                        cover: {
                          thumbnail_url:
                            summary.collections.reading.previews[0]
                              .thumbnail_url,
                        },
                      },
                    ]
                  : [],
              },
            ],
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/index/status") {
        await route.fulfill({
          json: {
            schema_version: "1.0",
            scope: "reading",
            status: "idle",
            rerun_requested: false,
            generation: 1,
            stats: {},
          },
        });
        return true;
      }
      if (url.pathname === "/api/content/source-summary") {
        await route.fulfill({ json: summary });
        return true;
      }
      if (url.pathname === "/api/content/continue") {
        await route.fulfill({ json: { items: [] } });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    };
    await installStrictApiMock(page, "home cover cache", handler);
    await page.goto("/nav");
    await expect(
      page.getByText(bookTitle, { exact: true }).first(),
    ).toBeVisible();
    const local = page
      .locator(coverSlot)
      .locator('img[data-client-media-source="local"]');
    await expect(local).toBeVisible();
    await expect
      .poll(() =>
        local.evaluate(
          (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
        ),
      )
      .toBe(true);
    expect(freshReads).toEqual([undefined]);
    const warmUri = await local.getAttribute("src");
    await page.evaluate((slotSelector) => {
      const state = { blankFrames: 0, sampledFrames: 0, frame: 0 };
      (
        window as typeof window & { coverPaintProbe: typeof state }
      ).coverPaintProbe = state;
      const sample = () => {
        for (const slot of document.querySelectorAll(slotSelector)) {
          const bounds = slot.getBoundingClientRect();
          if (
            !bounds.width ||
            !bounds.height ||
            bounds.bottom <= 0 ||
            bounds.top >= innerHeight ||
            !slot.checkVisibility({
              opacityProperty: true,
              visibilityProperty: true,
            })
          )
            continue;
          state.sampledFrames++;
          const image = slot.querySelector("img");
          if (
            !image?.complete ||
            !image.naturalWidth ||
            getComputedStyle(image).opacity === "0"
          )
            state.blankFrames++;
        }
        state.frame = requestAnimationFrame(sample);
      };
      state.frame = requestAnimationFrame(sample);
    }, coverSlot);
    for (const destination of ["Home", "Library", "Home"] as const) {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(page).toHaveURL(/\/settings/);
      await expect(local).toHaveCount(0);
      await page
        .getByRole("button", { name: destination, exact: true })
        .click();
      await expect(page).toHaveURL(
        destination === "Home" ? /\/nav/ : /\/library/,
      );
      await expect(local).toHaveAttribute("src", warmUri!);
      await expect(local).toBeVisible();
      expect(freshReads).toEqual([undefined]);
    }
    const paint = await page.evaluate(() => {
      const state = (
        window as typeof window & {
          coverPaintProbe: {
            blankFrames: number;
            sampledFrames: number;
            frame: number;
          };
        }
      ).coverPaintProbe;
      cancelAnimationFrame(state.frame);
      return state;
    });
    expect(paint.sampledFrames).toBeGreaterThan(0);
    expect(paint.blankFrames).toBe(0);
    // Only denial needs a peer. Each tab can independently validate a stale
    // cover during background thumbnail preparation.
    const peer = validation === "denied" ? await context.newPage() : null;
    if (peer) {
      // Reuse the seeded session without rewriting its expiry.
      await installStrictApiMock(peer, "peer home cover cache", handler);
      const peerLocal = peer
        .locator(coverSlot)
        .locator('img[data-client-media-source="local"]');
      await peer.goto("/nav");
      await expect(peerLocal).toBeVisible();
      expect(freshReads).toEqual([undefined]);
    }
    await ageImages(page);
    refreshing = true;
    let restoringUri: string | null = null;
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect.poll(() => ownerRevalidations).toEqual(['"cover-v1"']);
      await expect(local).toBeVisible();
      await expect
        .poll(() =>
          local.evaluate(
            (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
          ),
        )
        .toBe(true);
      expect(ownerRevalidations).toEqual(['"cover-v1"']);
      if (peer) {
        release();
        const tabs = [page, peer];
        const coverImages = (tab: Page) =>
          tab.locator(coverSlot).locator("img[data-client-media-source]");
        for (const tab of tabs) {
          await expect(coverImages(tab)).toHaveCount(0);
          await expect(
            tab.getByText(bookTitle, { exact: true }).first(),
          ).toBeVisible();
        }

        // Before observing the denial, the peer can independently start a read
        // with the stale validator or miss after eviction. It never gets its
        // own 403 in this fixture: both covers withdrew on the owner's denial.
        const readsBeforeReconnect = [...peerReads];
        expect(readsBeforeReconnect.length).toBeLessThanOrEqual(1);
        for (const validator of readsBeforeReconnect)
          expect([undefined, '"cover-v1"']).toContain(validator);

        for (const tab of tabs) {
          await tab.evaluate(async () => {
            window.dispatchEvent(new Event("online"));
            await new Promise<void>((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            );
          });
          await expect(coverImages(tab)).toHaveCount(0);
        }
        expect(ownerRevalidations).toEqual(['"cover-v1"']);
        expect(peerReads).toEqual(readsBeforeReconnect);
        return;
      }
      restoringUri = await local.getAttribute("src");
      await local.evaluate((image) => {
        const changes: string[] = [];
        (
          window as typeof window & { mediaRefreshMutations: string[] }
        ).mediaRefreshMutations = changes;
        new MutationObserver((records) => {
          for (const record of records) changes.push(record.attributeName!);
        }).observe(image, {
          attributes: true,
          attributeFilter: ["src", "style"],
        });
      });
    } finally {
      release();
      finishPeer();
    }
    // A renewed warm lease proves onCached -> final has completed in the real
    // shared hook, not merely that the HTTP headers or index commit arrived.
    await expect
      .poll(() =>
        page.evaluate(
          async ({ modulePath, uri, runtimePath }) => {
            // Use the app's actual URL including Vite's HMR stamp, not a
            // second unbound singleton from an unstamped dynamic import.
            if (!runtimePath)
              throw new Error("Mounted cache runtime was not loaded");
            const backendPath = "/src/utils/backendEndpoint.ts";
            const { getWebMediaCache } = (await import(
              /* @vite-ignore */ runtimePath
            )) as typeof import("../src/lib/webClientCache");
            const { resolveBackendOrigin } = (await import(
              /* @vite-ignore */ backendPath
            )) as typeof import("../src/utils/backendEndpoint");
            const { createMediaDescriptor } = (await import(
              /* @vite-ignore */ modulePath
            )) as typeof import("../../../packages/shared/src/clientCache/media/validation");
            const descriptor = createMediaDescriptor(
              uri,
              resolveBackendOrigin(),
            );
            const updatedAt = descriptor
              ? getWebMediaCache().warm.peek(descriptor)?.result.updatedAt
              : undefined;
            return updatedAt !== undefined && Date.now() - updatedAt < 60_000;
          },
          {
            modulePath: `/@fs/${resolve("../../packages/shared/src/clientCache/media/validation.ts").replace(/\\/g, "/")}`,
            uri: summary.collections.reading.previews[0].thumbnail_url,
            runtimePath: runtimeModuleUrl,
          },
        ),
      )
      .toBe(true);
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await expect(local).toHaveAttribute("src", restoringUri!);
    await expect(local).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (window as typeof window & { mediaRefreshMutations: string[] })
            .mediaRefreshMutations,
      ),
    ).toEqual([]);
    expect(ownerRevalidations).toEqual(['"cover-v1"']);
  });
