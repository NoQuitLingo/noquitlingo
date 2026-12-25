import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { platform, release, arch } from "node:os";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { expect, test, type Page, type Request } from "@playwright/test";
import {
  e2eAccessToken,
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "../e2e/helpers/apiMock";

const WAN_MS = 1500;
const OBSERVE_MS = 3000;
const RUNS = 3;
const SOURCE_TITLE = "Benchmark Shelf Book";
const RESUME_TITLE = "Benchmark Resume Chapter";
const COVER =
  "/api/content/asset?source_id=epub:benchmark-book:0&asset_path=cover.png&version=benchmark-v1";
const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lpT0VQAAAABJRU5ErkJggg==",
  "base64",
);
const summary = {
  schema_version: "1.0",
  collections: {
    reading: {
      count: 1,
      previews: [
        {
          id: "epub:benchmark-book",
          source_type: "epub",
          item_id: "benchmark-book",
          title: SOURCE_TITLE,
          subtitle: "Local EPUB Library",
          thumbnail_url: COVER,
        },
      ],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
};
const resume = {
  items: [
    {
      id: "epub:benchmark-book:0",
      source_type: "epub",
      content_id: "benchmark-book",
      source_id: "epub:benchmark-book:0",
      mode: "reading",
      title: RESUME_TITLE,
      subtitle: "Chapter one",
      progress_percent: 35,
      path: "/reading?book_id=benchmark-book",
      cover_image_url: COVER,
    },
  ],
};
type Profile = "cold" | "warm-same-runtime" | "reload-durable";
type NetworkRow = {
  path: string;
  kind: "api" | "development-assets";
  method: string;
  started: number;
  finished?: number;
  status?: number;
  responseBodyBytes?: number;
  bodyUnavailable?: boolean;
  encodedBytes?: number;
  fromDiskCache?: boolean;
  failed?: boolean;
};

async function fixture(page: Page) {
  await installAuthenticatedSession(page);
  await page.addInitScript((accessToken) => {
    if (localStorage.getItem("auth_account_registry_v1")) return;
    localStorage.setItem(
      "auth_account_registry_v1",
      JSON.stringify({
        version: 1,
        activeAccountId: "cache-benchmark-account",
        migratedLegacy: true,
        accounts: [
          {
            id: "cache-benchmark-account",
            email: "e2e@example.com",
            backendBaseUrl: location.origin,
            status: "active",
            createdAt: "2026-09-08T00:00:00.000Z",
            lastUsedAt: "2026-09-08T00:00:00.000Z",
          },
        ],
        tokensByAccountId: {
          "cache-benchmark-account": {
            accessToken,
            tokenExpiry: Date.now() + 3600_000,
          },
        },
      }),
    );
  }, e2eAccessToken);
  await installStrictApiMock(
    page,
    "Home controlled benchmark",
    async (route, url) => {
      // Every API response has the same controlled latency, including auth. No clock mocking.
      await new Promise((resolveDelay) => setTimeout(resolveDelay, WAN_MS));
      if (url.pathname === "/api/auth/registration-status") {
        await route.fulfill({ json: { registration_allowed: true } });
        return true;
      }
      if (
        url.pathname === "/api/content/source-summary" ||
        url.pathname === "/api/content/continue"
      ) {
        const etag = url.pathname.endsWith("source-summary")
          ? '"benchmark-summary-v1"'
          : '"benchmark-resume-v1"';
        if (route.request().headers()["if-none-match"] === etag)
          await route.fulfill({ status: 304, headers: { ETag: etag } });
        else
          await route.fulfill({
            json: url.pathname.endsWith("source-summary") ? summary : resume,
            headers: { ETag: etag },
          });
        return true;
      }
      if (url.pathname === "/api/content/asset") {
        expect(url.searchParams.get("source_id")).toBe("epub:benchmark-book:0");
        expect(url.searchParams.get("asset_path")).toBe("cover.png");
        await route.fulfill({
          contentType: "image/png",
          body: image,
          headers: {
            ETag: '"benchmark-cover-v1"',
            "Cache-Control": "private, max-age=0",
          },
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      return fulfillNavBootstrapRoute(route, url);
    },
  );
}

async function storageEvidence(page: Page) {
  return page.evaluate(async () => {
    const names = (await indexedDB.databases()).map((item) => item.name);
    const readRows = async (
      name: string,
      store: string,
    ): Promise<Array<{ scope: string; bytes: number }>> => {
      if (!names.includes(name)) return [];
      const db = await new Promise<IDBDatabase>((resolveDb, reject) => {
        const opening = indexedDB.open(name);
        opening.onsuccess = () => resolveDb(opening.result);
        opening.onerror = () =>
          reject(new Error("Benchmark cache read failed"));
      });
      try {
        return await new Promise((resolveRows, reject) => {
          const request = db
            .transaction(store, "readonly")
            .objectStore(store)
            .getAll();
          request.onsuccess = () => resolveRows(request.result);
          request.onerror = () =>
            reject(new Error("Benchmark metadata read failed"));
        });
      } finally {
        db.close();
      }
    };
    const json = await readRows("noquitlingo-client-read-cache", "metadata");
    const media = await readRows("noquitlingo-client-media-index", "entries");
    const rows = [...json, ...media];
    return {
      jsonEntries: json.length,
      jsonPayloadBytes: json.reduce((sum, row) => sum + row.bytes, 0),
      imageEntries: media.length,
      imagePayloadBytes: media.reduce((sum, row) => sum + row.bytes, 0),
      expectedScopeOnly:
        rows.length > 0 &&
        rows.every(
          (row) =>
            row.scope ===
            JSON.stringify([location.origin, "cache-benchmark-account"]),
        ),
      serviceWorkerControlled: Boolean(navigator.serviceWorker.controller),
    };
  });
}

test("controlled 1.5 second WAN Home cold, warm and durable reload raw samples", async ({
  browser,
  baseURL,
}, testInfo) => {
  const samples: Array<Record<string, unknown>> = [];
  const root = resolve(import.meta.dirname, "../../..");
  for (let run = 1; run <= RUNS; run++) {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 1600 },
      serviceWorkers: "block",
      locale: "en-US",
    });
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    await session.send("Network.enable");
    await session.send("Network.setCacheDisabled", { cacheDisabled: true });
    await fixture(page);
    const rows = new Map<Request, NetworkRow>();
    const cdpRows = new Map<
      string,
      { path: string; started: number; bytes?: number; cached?: boolean }
    >();
    session.on("Network.requestWillBeSent", (event) => {
      const url = new URL(event.request.url);
      if (!["http:", "https:"].includes(url.protocol)) return;
      cdpRows.set(event.requestId, {
        path: url.pathname,
        started: performance.now(),
      });
    });
    session.on("Network.responseReceived", (event) => {
      const row = cdpRows.get(event.requestId);
      if (row) row.cached = Boolean(event.response.fromDiskCache);
    });
    session.on("Network.loadingFinished", (event) => {
      const row = cdpRows.get(event.requestId);
      if (row) row.bytes = event.encodedDataLength;
    });
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (!["http:", "https:"].includes(url.protocol)) return;
      rows.set(request, {
        path: url.pathname,
        method: request.method(),
        kind: url.pathname.startsWith("/api/") ? "api" : "development-assets",
        started: performance.now(),
      });
    });
    page.on("requestfinished", (request) => {
      const row = rows.get(request);
      if (!row) return;
      row.finished = performance.now();
      void request.response().then(async (response) => {
        if (!response) return;
        row.status = response.status();
        if (row.kind === "api") {
          if (response.status() === 304 || response.status() === 204)
            row.responseBodyBytes = 0;
          else {
            const body = await response.body().catch(() => null);
            if (body) row.responseBodyBytes = body.length;
            else row.bodyUnavailable = true;
          }
        }
      });
    });
    page.on("requestfailed", (request) => {
      const row = rows.get(request);
      if (row) {
        row.finished = performance.now();
        row.failed = true;
      }
    });
    try {
      for (const profile of [
        "cold",
        "warm-same-runtime",
        "reload-durable",
      ] as Profile[]) {
        if (profile === "warm-same-runtime") {
          const awayReady = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
              "/api/auth/registration-status",
          );
          await page.evaluate(() => {
            history.pushState({}, "", "/login?mode=add-account");
            window.dispatchEvent(new PopStateEvent("popstate"));
          });
          await expect(
            page.getByRole("button", { name: SOURCE_TITLE, exact: true }),
          ).toHaveCount(0);
          await awayReady;
        }
        const before = profile === "cold" ? null : await storageEvidence(page);
        const started = performance.now();
        if (profile === "cold")
          await page.goto("/nav", { waitUntil: "domcontentloaded" });
        else if (profile === "reload-durable")
          await page.reload({ waitUntil: "domcontentloaded" });
        else
          await page.evaluate(() => {
            history.pushState({}, "", "/nav");
            window.dispatchEvent(new PopStateEvent("popstate"));
          });
        const source = page.getByRole("button", {
          name: SOURCE_TITLE,
          exact: true,
        });
        await expect(source).toBeVisible();
        await expect(
          page.getByText(RESUME_TITLE, { exact: true }).first(),
        ).toBeVisible();
        const textReady = performance.now();
        const cover = source.locator("img");
        await expect(cover).toBeVisible();
        await expect
          .poll(() =>
            cover.evaluate((element) => {
              const img = element as HTMLImageElement;
              return (
                img.complete && img.naturalWidth > 0 && Boolean(img.currentSrc)
              );
            }),
          )
          .toBe(true);
        const decoded = await cover.evaluate(async (element) => {
          const img = element as HTMLImageElement;
          await img.decode();
          await new Promise<void>((resolvePaint) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolvePaint()),
            ),
          );
          return {
            width: img.naturalWidth,
            height: img.naturalHeight,
            source: img.dataset.clientMediaSource ?? "unknown",
          };
        });
        expect(decoded.width).toBeGreaterThan(0);
        const ready = performance.now();
        await page.waitForTimeout(OBSERVE_MS);
        const end = performance.now();
        const storage = await storageEvidence(page);
        expect(storage.expectedScopeOnly).toBe(true);
        expect(storage.imageEntries).toBeGreaterThan(0);
        const requests = [...rows.values()]
          .filter((row) => row.started >= started && row.started <= end)
          .map((row) => ({
            ...row,
            startedMs: Math.round(row.started - started),
            finishedMs:
              row.finished === undefined
                ? null
                : Math.round(row.finished - started),
            started: undefined,
            finished: undefined,
            phase: row.started < ready ? "before-ready" : "after-ready",
          }));
        const network = [...cdpRows.values()].filter(
          (row) => row.started >= started && row.started <= end,
        );
        const phaseTotals = (phase: string) => {
          const selected = requests.filter((row) => row.phase === phase);
          const delivered = [...rows.values()].filter(
            (row) =>
              row.started >= started &&
              row.started <= end &&
              row.kind === "api" &&
              row.finished !== undefined &&
              row.finished <= end &&
              (phase === "before-ready"
                ? row.finished < ready
                : row.finished >= ready),
          );
          return {
            requests: selected.length,
            apiRequests: selected.filter((row) => row.kind === "api").length,
            apiBodyBytesForInitiatedRequests: selected.reduce(
              (sum, row) => sum + (row.responseBodyBytes ?? 0),
              0,
            ),
            apiBodyBytesDelivered: delivered.reduce(
              (sum, row) => sum + (row.responseBodyBytes ?? 0),
              0,
            ),
          };
        };
        samples.push({
          run,
          profile,
          order: samples.length + 1,
          textReadyMs: Math.round(textReady - started),
          contentAndDecodedCoverReadyMs: Math.round(ready - started),
          observedAfterReadyMs: Math.round(end - ready),
          beforeReady: phaseTotals("before-ready"),
          afterReady: phaseTotals("after-ready"),
          cdpEncodedBytes: network.reduce(
            (sum, row) => sum + (row.bytes ?? 0),
            0,
          ),
          httpDiskHits: network.filter((row) => row.cached).length,
          pendingAtObservationEnd: requests.filter(
            (row) => row.finishedMs === null,
          ).length,
          unavailableBodyMeasurements: requests.filter(
            (row) => row.bodyUnavailable,
          ).length,
          decoded,
          storageBefore: before,
          storageAfter: storage,
          requests,
        });
      }
    } finally {
      await context.close();
    }
  }
  const report = {
    manifest: {
      commit: execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root,
        encoding: "utf8",
      }).trim(),
      dirty: Boolean(
        execFileSync("git", ["status", "--porcelain"], {
          cwd: root,
          encoding: "utf8",
        }).trim(),
      ),
      generatedAt: new Date().toISOString(),
      buildKind: "dev",
      browser: browser.version(),
      os: { platform: platform(), release: release(), arch: arch() },
      appOrigin: baseURL,
      backendOrigin: baseURL,
      accountAlias: "synthetic-e2e-user",
      sourceId: "epub:benchmark-book:0",
      sourceRevision: "benchmark-v1",
      coverSha256: createHash("sha256").update(image).digest("hex"),
      coverBytes: image.length,
      summaryBytes: Buffer.byteLength(JSON.stringify(summary)),
      resumeBytes: Buffer.byteLength(JSON.stringify(resume)),
      timedAction:
        "Diagnostic direct Home entry; synthetic same-runtime return; document reload (not a browser process restart)",
      readiness:
        "Visible shelf + resume titles and visible shelf img.decode(), natural size > 0, followed by two animation frames",
      latencyModel: `${WAN_MS}ms fixed delay per mocked API response, including authentication; no bandwidth/DNS/TLS model`,
      observationMs: OBSERVE_MS,
      cacheProfiles: {
        cold: "New isolated browser context each round; empty auth/app storage then deterministic account seed; shared browser process/Vite module server already warm",
        "warm-same-runtime":
          "Same context/runtime; Home unmounted via add-account route then synthetic popstate back; app JSON/media/HTTP disabled state retained",
        "reload-durable":
          "Document and in-memory application runtime recreated; IndexedDB/CacheStorage/account state retained",
      },
      httpCache:
        "Explicit CDP disabled in all profiles; Playwright routing also disables HTTP cache",
      serviceWorker: "Blocked; this is ordinary Web, not PWA",
      bytes:
        "API decoded response bodies counted separately from CDP encodedDataLength (includes development assets and transport overhead). Request phase classified by initiation; completion timestamps retained.",
      limits:
        "Three samples each; report median and maximum only, never stable p95. Synthetic tiny image/single source and Vite build do not establish production/native/mobile or large-library gains. No performance threshold is added to CI.",
    },
    summaries: ["cold", "warm-same-runtime", "reload-durable"].map(
      (profile) => {
        const values = samples
          .filter((sample) => sample.profile === profile)
          .map((sample) => Number(sample.contentAndDecodedCoverReadyMs))
          .sort((a, b) => a - b);
        return {
          profile,
          count: values.length,
          rawMs: values,
          p50Ms: values[Math.floor(values.length / 2)],
          maxMs: Math.max(...values),
        };
      },
    ),
    samples,
  };
  const output = resolve(
    root,
    ".local/cache-verification/home-cache-benchmark.json",
  );
  await mkdir(resolve(root, ".local/cache-verification"), { recursive: true });
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await testInfo.attach("home-cache-benchmark", {
    body: JSON.stringify(report, null, 2),
    contentType: "application/json",
  });
});
