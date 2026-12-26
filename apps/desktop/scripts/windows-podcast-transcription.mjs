// Opt-in packaged Windows gate, using only disposable profiles and local models.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { startCacheFirstPaintFixture } from "../../../scripts/testing/cache-first-paint-fixture.mjs";

const episodeId = 42;
const account = "offline-podcast-account";

async function signIn(page, fixture, settings, scope) {
  await page.waitForURL("**/login**");
  await page.evaluate(
    ({ token, id, settings }) => {
      const now = new Date().toISOString();
      localStorage.setItem("user_settings", JSON.stringify(settings));
      localStorage.setItem(
        "auth_account_registry_v1",
        JSON.stringify({
          version: 1,
          migratedLegacy: true,
          activeAccountId: id,
          accounts: [
            {
              id,
              email: "cache-fixture@example.test",
              backendBaseUrl: settings.backendBaseUrl,
              status: "active",
              createdAt: now,
              lastUsedAt: now,
            },
          ],
          tokensByAccountId: {
            [id]: { accessToken: token, tokenExpiry: Date.now() + 3600000 },
          },
        }),
      );
    },
    { token: fixture.token, id: account, settings },
  );
  await page.reload();
  await page.waitForFunction(() => !location.pathname.startsWith("/login"));
  // An old SQLite generation alone does not establish a signed-in owner.
  await page.evaluate(async (scope) => {
    const shell = window.noQuitLingoDesktop;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (
        (await shell.localData.generation(scope)) > 0 &&
        (await shell.podcastTranscription.ready(scope, []).then(
          () => true,
          () => false,
        ))
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Podcast owner not admitted");
  }, scope);
}

async function checkGpu(page, owner) {
  await page.evaluate(async ({ scope, episodeId }) => {
    const api = window.noQuitLingoDesktop.podcastTranscription;
    const [gpu] = await api.devices();
    if (!gpu)
      throw new Error("A Vulkan GPU was requested but none was detected");
    const job = {
      scope,
      episodeId,
      model: "nano",
      requestId: crypto.randomUUID(),
    };
    const rejected = await api.start({ ...job, hardware: "missing-gpu" }).then(
      () => false,
      () => true,
    );
    if (!rejected) throw new Error("Missing GPU bypassed manual selection");
    let actual;
    const unsubscribe = api.subscribe((event) => {
      if (event.requestId === job.requestId && event.device)
        actual = event.device;
    });
    try {
      await api.start({ ...job, hardware: gpu.id });
      if (actual !== gpu.name)
        throw new Error("Did not run on the requested GPU");
    } finally {
      unsubscribe();
    }
  }, owner);
  console.log(
    "Packaged podcast transcription: manual Vulkan and missing GPU rejection passed.",
  );
}

async function checkInterruptedReplacement(page, owner, path) {
  // Preserve size and modification time, like an episode with a changed ad.
  // Only hashing the bytes can distinguish this replacement from the original.
  const original = readFileSync(path);
  const changed = Buffer.from(original);
  changed[changed.length - 1] ^= 1;
  const { atime, mtime } = statSync(path);
  const write = (data) => {
    writeFileSync(path, data);
    utimesSync(path, atime, mtime);
  };
  await page.exposeFunction("replaceFixtureAudio", () => write(changed));
  const before = await page.evaluate(async ({ scope, episodeId }) => {
    const api = window.noQuitLingoDesktop.podcastTranscription;
    const previous = await api.read(scope, episodeId);
    const other = JSON.stringify([JSON.parse(scope)[0], "different"]);
    for (const action of ["cancel", "switch", "replace"]) {
      const requestId = crypto.randomUUID();
      const job = {
        scope,
        episodeId,
        model: "nano",
        hardware: "cpu",
        requestId,
      };
      let interrupted;
      const unsubscribe = api.subscribe((event) => {
        if (event.requestId !== requestId || event.stage !== "transcribing")
          return;
        interrupted =
          action === "cancel"
            ? api.cancel(requestId)
            : action === "switch"
              ? api.setOwner(other)
              : window.replaceFixtureAudio();
      });
      const rejected = await api.start(job).then(
        () => false,
        () => true,
      );
      unsubscribe();
      if (!interrupted || !rejected)
        throw new Error(`Expected interruption: ${action}`);
      await interrupted;
      if (action === "switch") {
        const denied = await api.read(scope, episodeId).then(
          () => false,
          () => true,
        );
        if (!denied)
          throw new Error("Previous owner's transcript was readable");
        await api.setOwner(scope);
      }
      const current = await api.read(scope, episodeId);
      if (action === "replace") {
        if (current || (await api.ready(scope, [episodeId])).length)
          throw new Error("Stale audio matched");
      } else if (current?.revision !== previous.revision)
        throw new Error(`Lost transcript on ${action}`);
    }
    return previous.revision;
  }, owner);
  write(original);
  const restored = await page.evaluate(async ({ scope, episodeId }) => {
    return (
      await window.noQuitLingoDesktop.podcastTranscription.read(
        scope,
        episodeId,
      )
    )?.revision;
  }, owner);
  assert.equal(restored, before);
}

async function checkPlayback(page) {
  await page.waitForLoadState("domcontentloaded");
  await page.goto(new URL(`/player/podcast/${episodeId}`, page.url()).href);
  const row = page.locator('[data-audio-segment-index="2"]');
  const show = page.getByRole("button", {
    name: "Show transcript",
    exact: true,
  });
  await row.or(show).first().waitFor();
  if (await show.isVisible()) await show.click();
  await row.waitFor();
  assert.match(await row.innerText(), /street was almost empty/i);
  await row.locator("[data-audio-segment-time]").click();
  await page.waitForFunction(() => {
    const time = Number(
      document.querySelector('[aria-label="Seek audio"]')?.value,
    );
    return time >= 6 && time < 11;
  });
  await row
    .locator("[data-active-transcript-span]")
    .first()
    .waitFor({ timeout: 5000 });
}

export async function verifyOfflineTranscription(withClient, area, models) {
  const profile = mkdtempSync(join(area, "podcast-"));
  const modelDirectory = join(profile, "podcast-models");
  mkdirSync(modelDirectory);
  for (const id of ["nano", "full"])
    copyFileSync(
      join(models, `${id}.gguf`),
      join(modelDirectory, `${id}.gguf`),
    );
  const path = join(profile, "episode.mp3");
  copyFileSync(
    join(
      import.meta.dirname,
      "../../web/src/features/desktop-onboarding/artwork/rainy-morning.mp3",
    ),
    path,
  );
  const fixture = await startCacheFirstPaintFixture();
  const settings = {
    desktopRuntimeMode: "self-hosted",
    backendOverrideEnabled: true,
    backendBaseUrl: fixture.baseUrl,
    cloudSyncEnabled: true,
  };
  const scope = JSON.stringify([fixture.baseUrl, account]);
  const owner = { scope, episodeId };
  const indexDir = join(profile, "noquitlingo");
  mkdirSync(indexDir, { recursive: true });
  // Keep the indexed millisecond exact across Windows Date/FILETIME conversion.
  const timestamp = Math.floor(Date.now() / 1000);
  utimesSync(path, timestamp, timestamp);
  const { size, mtimeMs } = statSync(path);
  const digest = createHash("sha256").update(scope).digest("hex");
  const row = {
    path,
    size,
    mtimeMs: Math.floor(mtimeMs),
    updatedAt: new Date().toISOString(),
    sourceTitle: "Offline narration",
    ownsFile: true,
  };
  writeFileSync(
    join(indexDir, `desktop_exported_audio_map_v2_${digest}.json`),
    JSON.stringify({ version: 2, scope, records: { [episodeId]: row } }),
  );
  let online = true;
  try {
    await withClient(
      async (page) => {
        await signIn(page, fixture, settings, scope);
        await page.goto(new URL("/settings", page.url()).href);
        const provider = page.getByRole("group", {
          name: "Podcast transcription",
          exact: true,
        });
        await provider
          .getByRole("button", { name: "Cloud", pressed: true })
          .waitFor();
        await provider.getByRole("button", { name: "On this device" }).click();
        for (const name of [
          "Cohere Transcribe 2.0 Nano",
          "Cohere Transcribe 2.0",
        ]) {
          await page
            .getByRole("group", { name, exact: true })
            .getByText("Installed", { exact: true })
            .waitFor();
        }
        await page
          .getByRole("group", { name: "Hardware", exact: true })
          .getByRole("button", { name: "Auto" })
          .click();
        await page.getByRole("button", { name: "CPU", exact: true }).click();
        await fixture.close();
        online = false;
        await page.goto(new URL("/podcast/downloads", page.url()).href);
        await page
          .getByRole("button", {
            name: "Generate transcript for intensive listening",
            exact: true,
          })
          .click();
        await page
          .getByRole("button", { name: /Click to enter intensive listening/ })
          .waitFor({ timeout: 120_000 });
        await checkInterruptedReplacement(page, owner, path);
        if (process.argv.includes("--podcast-gpu")) await checkGpu(page, owner);
        await page.evaluate(() =>
          window.noQuitLingoDesktop.podcastTranscription.removeModel("nano"),
        );
        // Matching private transcripts still win after a provider change.
        await page.goto(new URL("/settings", page.url()).href);
        await provider.getByRole("button", { name: "Cloud" }).click();
      },
      profile,
      settings,
    );

    // Restart independently for each provider model, with its weights removed.
    let previous;
    for (const model of ["nano", "full"]) {
      await withClient(
        async (page) => {
          await checkPlayback(page);
          const result = await page.evaluate(async ({ scope, episodeId }) => {
            const api = window.noQuitLingoDesktop.podcastTranscription;
            const { revision, segments } = await api.read(scope, episodeId);
            return {
              revision,
              sentences: segments.length,
              words: segments.flatMap((s) => s.timed_spans).length,
            };
          }, owner);
          assert.equal(result.sentences, 9);
          assert.equal(result.words, 64);
          assert.notEqual(result.revision, previous);
          previous = result.revision;
          await page.evaluate(
            async ({ scope, episodeId, model }) => {
              const api = window.noQuitLingoDesktop.podcastTranscription;
              if (model === "nano") {
                await api.start({
                  scope,
                  episodeId,
                  model: "full",
                  hardware: "cpu",
                  requestId: crypto.randomUUID(),
                });
                await api.removeModel("full");
              } else {
                await api.removeTranscript(scope, episodeId);
                if (await api.read(scope, episodeId))
                  throw new Error("Removal failed");
              }
            },
            { ...owner, model },
          );
        },
        profile,
        settings,
      );
    }
    assert(
      !fixture.requests.some(({ path }) =>
        /transcri|\/player\/podcast\//i.test(path),
      ),
    );
    console.log(
      "Packaged podcast transcription: offline Downloads, CPU Nano + Full, cancellation, account switch, changed audio, cold restarts, seek, word timing and removal passed.",
    );
  } finally {
    if (online) await fixture.close();
  }
}
