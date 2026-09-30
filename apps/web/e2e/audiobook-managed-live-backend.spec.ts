import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { removeLibraryEntryThroughUi } from "./helpers/libraryRemoval";

// The Python process test owns this directory, real App and synthetic recordings.
// No API interception or media replacement: only the server's ASR engine is a
// controlled fixture. This is not live-provider or native-client qualification.
const root = process.env.LUMORALINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(!root, "Run tests/e2e/test_managed_audiobook_browser.py");
test.use({ trace: "off", video: "off", screenshot: "off" });
test.setTimeout(210_000);

type MediaProbe = {
  elements: Array<{ audio: HTMLAudioElement; resets: number; pauses: number }>;
  baseline?: {
    entry: MediaProbe["elements"][number];
    time: number;
    source: string;
    resets: number;
    pauses: number;
  };
};
type ProbeWindow = Window & { managedAudioProbe: MediaProbe };

async function capturePlaybackBaseline(page: Page) {
  await page.getByTestId("app-audiobook-audio").evaluate((element) => {
    const audio = element as HTMLAudioElement;
    // Observe the real app-lived element, without replacing any media methods.
    const entry = { audio, resets: 0, pauses: 0 };
    audio.addEventListener("emptied", () => entry.resets++);
    audio.addEventListener("loadstart", () => entry.resets++);
    audio.addEventListener("pause", () => entry.pauses++);
    (window as ProbeWindow).managedAudioProbe = {
      elements: [entry],
      baseline: {
        entry,
        time: audio.currentTime,
        source: audio.currentSrc,
        resets: 0,
        pauses: 0,
      },
    };
  });
}

async function account(request: APIRequestContext) {
  const id = randomUUID();
  const credentials = {
    email: `managed-browser-${id}@example.com`,
    username: `managed-${id.slice(0, 8)}`,
    password: `${id}!Aa9`,
  };
  const created = await request.post("/api/auth/register", {
    data: credentials,
  });
  expect(created.status()).toBe(201);
  const login = await request.post("/api/auth/login", { data: credentials });
  expect(login.status()).toBe(200);
  const { access_token } = await login.json();
  return { credentials, headers: { Authorization: `Bearer ${access_token}` } };
}

async function signInAndUpload(
  page: Page,
  credentials: Awaited<ReturnType<typeof account>>["credentials"],
) {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill(credentials.email);
  await page.locator('input[type="password"]').fill(credentials.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL("**/nav");
  await page.goto("/audiobook");
  await uploadFromLibrary(page);
}

async function uploadFromLibrary(page: Page) {
  await page
    .getByRole("button", { name: "Add audiobook", exact: true })
    .first()
    .click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add files", exact: true }).click();
  await (await chooser).setFiles(path.join(root!, "managed-browser.zip"));
  const progress = page.getByTestId("content-upload-progress");
  await expect(progress).toContainText("Files added", { timeout: 90_000 });
  await expect(progress).toContainText("1 of 1 finished");
  await progress.getByRole("button", { name: "Dismiss upload status" }).click();
}

async function getJson(
  request: APIRequestContext,
  url: string,
  headers: Record<string, string>,
) {
  const response = await request.get(url, { headers });
  expect(response.status(), new URL(url, "http://fixture").pathname).toBe(200);
  return response.json();
}

test("real upload, chapter-two playback, private ASR refresh and live withdrawal", async ({
  page,
  browser,
  request,
}) => {
  const fixture = JSON.parse(
    await readFile(path.join(root!, "fixture.json"), "utf8"),
  ) as {
    title: string;
    text: string;
    audio_sha256: Record<string, string>;
  };
  const catalogReads: Array<{ status: number; count?: number }> = [];
  page.on("response", async (response) => {
    if (new URL(response.url()).pathname === "/api/content/audiobook/library") {
      const body = await response.json().catch(() => ({}));
      catalogReads.push({
        status: response.status(),
        count: body.items?.length,
      });
    }
  });
  const alice = await account(request);
  await signInAndUpload(page, alice.credentials);
  const library = await getJson(
    request,
    "/api/content/audiobook/library",
    alice.headers,
  );
  const book = library.items.find(
    (item: { title: string }) => item.title === fixture.title,
  );
  expect(
    book,
    "Ready import is present in the authenticated SQL catalog",
  ).toBeTruthy();
  await expect(
    page.getByRole("heading", { name: fixture.title, exact: true }),
    `Automatic catalog reads: ${JSON.stringify(catalogReads)}`,
  ).toBeVisible();
  const bookPath = `/api/content/audiobook/books/${encodeURIComponent(book.id)}`;
  const rootPath = `/api/content/audiobook/${encodeURIComponent(book.id)}`;
  const corePath = `/api/content/player/audiobook/${encodeURIComponent(book.id)}?track=1`;
  const details = await getJson(request, bookPath, alice.headers);
  expect(
    details.chapters.map(
      (chapter: { transcript_status: string }) => chapter.transcript_status,
    ),
  ).toEqual(["missing", "missing"]);

  const bob = await account(request);
  const peerContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  const peer = await peerContext.newPage();
  try {
    await signInAndUpload(peer, bob.credentials);
    const bobLibrary = await getJson(
      request,
      "/api/content/audiobook/library",
      bob.headers,
    );
    expect(bobLibrary.items.map((item: { id: string }) => item.id)).toEqual([
      book.id,
    ]);

    await page
      .getByRole("heading", { name: fixture.title, exact: true })
      .click();
    await page.getByRole("button", { name: "Chapters", exact: true }).click();
    const chapters = page.getByRole("dialog", {
      name: "Chapters",
      exact: true,
    });
    const chapterTwo = chapters.getByRole("button", {
      name: /2 · 02 Chapter 2/,
    });
    await chapterTwo.click();
    await expect(page.getByTestId("desktop-audiobook-title")).toContainText(
      "02 Chapter 2",
    );
    await expect
      .poll(() =>
        page.getByTestId("app-audiobook-audio").evaluate((element) => {
          const audio = element as HTMLAudioElement;
          return (
            !audio.paused &&
            audio.currentTime > 1 &&
            audio.readyState >= 2 &&
            new URL(audio.currentSrc).searchParams.get("track") === "1"
          );
        }),
      )
      .toBe(true);
    await capturePlaybackBaseline(page);
    const row = chapterTwo.locator("..");
    const started = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `${rootPath}/transcribe` &&
        response.request().method() === "POST",
    );
    await row
      .getByRole("button", { name: "Generate transcript", exact: true })
      .click();
    const accepted = await started;
    expect(accepted.status()).toBe(200);
    expect(new URL(accepted.url()).searchParams.get("track")).toBe("1");
    await expect
      .poll(
        () => readFile(path.join(root!, "asr-entered"), "utf8").catch(() => ""),
        { timeout: 30_000 },
      )
      .toBe(fixture.audio_sha256["2"]);
    const pending = await getJson(request, bookPath, alice.headers);
    expect(pending.chapters[1].transcript_status).toBe("generating");
    expect(
      (await getJson(request, `${rootPath}/transcription?track=1`, bob.headers))
        .job,
    ).toBeNull();
    await writeFile(path.join(root!, "asr-release"), "release");
    // No navigation, reopening the book or explicit refresh between acceptance
    // and readiness: the app-lived observer must replace the current metadata.
    await expect(
      row.getByRole("button", {
        name: "Enter intensive listening",
        exact: true,
      }),
    ).toBeVisible({ timeout: 30_000 });
    expect(
      await page.evaluate(() => {
        const baseline = (window as ProbeWindow).managedAudioProbe.baseline!;
        const { entry } = baseline;
        return {
          sameElement:
            document.querySelector('[data-testid="app-audiobook-audio"]') ===
            entry.audio,
          sameSource: entry.audio.currentSrc === baseline.source,
          playing: !entry.audio.paused,
          advanced: entry.audio.currentTime > baseline.time,
          resets: entry.resets - baseline.resets,
          pauses: entry.pauses - baseline.pauses,
          error: entry.audio.error?.code ?? null,
        };
      }),
    ).toEqual({
      sameElement: true,
      sameSource: true,
      playing: true,
      advanced: true,
      resets: 0,
      pauses: 0,
      error: null,
    });
    const other = await getJson(request, bookPath, bob.headers);
    expect(
      other.chapters.map(
        (chapter: { transcript_status: string }) => chapter.transcript_status,
      ),
    ).toEqual(["missing", "missing"]);
    const generated = await getJson(request, corePath, alice.headers);
    expect(generated.full_text).toBe(fixture.text);
    expect((await getJson(request, corePath, bob.headers)).full_text).toBe("");

    const loadedCore = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === corePath.split("?")[0] &&
        url.searchParams.get("track") === "1"
      );
    });
    await row
      .getByRole("button", { name: "Enter intensive listening", exact: true })
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/player/audiobook/${book.id}\\?.*track=1`),
    );
    expect((await (await loadedCore).json()).full_text).toBe(fixture.text);
    await expect(
      page.getByText(fixture.text, { exact: true }).first(),
    ).toBeVisible();

    const access = await getJson(
      request,
      `${rootPath}/media-access?track=1`,
      alice.headers,
    );
    const head = await request.head(access.audio_url);
    expect(head.status()).toBe(200);
    const etag = head.headers().etag;
    expect(etag).toBeTruthy();
    await page.goto("/audiobook");
    const beforeRemovalCatalogs = catalogReads.length;
    await removeLibraryEntryThroughUi({
      page,
      kind: "audiobook",
      itemId: book.id,
      title: fixture.title,
      open: async () => {
        await page
          .getByRole("button", {
            name: `More options for ${fixture.title}`,
            exact: true,
          })
          .click();
        await page
          .getByLabel(`Remove ${fixture.title} from your library`, {
            exact: true,
          })
          .click();
      },
    });
    await expect(
      page.getByRole("heading", { name: fixture.title, exact: true }),
    ).toHaveCount(0);
    await expect
      .poll(() =>
        catalogReads
          .slice(beforeRemovalCatalogs)
          .some((read) => read.status === 200 && read.count === 0),
      )
      .toBe(true);
    // A still-unexpired capability and matching validator cannot bypass current
    // private membership, including body-free HEAD/conditional requests.
    const denied = await request.head(access.audio_url, {
      headers: { "If-None-Match": etag },
    });
    expect(denied.status()).toBe(404);
    expect(
      (await request.get(corePath, { headers: alice.headers })).status(),
    ).toBe(404);
    expect(
      (await request.get(bookPath, { headers: bob.headers })).status(),
    ).toBe(200);
    const bobAccess = await getJson(
      request,
      `${rootPath}/media-access?track=1`,
      bob.headers,
    );
    expect((await request.head(bobAccess.audio_url)).status()).toBe(200);

    // A fresh, explicit import revives only Alice's membership and retained
    // transcript selection. Removal neither deletes it nor selects it for Bob.
    await uploadFromLibrary(page);
    await expect(
      page.getByRole("heading", { name: fixture.title, exact: true }),
    ).toBeVisible();
    const restoredLibrary = await getJson(
      request,
      "/api/content/audiobook/library",
      alice.headers,
    );
    expect(
      restoredLibrary.items.map((item: { id: string }) => item.id),
    ).toEqual([book.id]);
    expect((await getJson(request, corePath, alice.headers)).full_text).toBe(
      fixture.text,
    );
    expect((await getJson(request, corePath, bob.headers)).full_text).toBe("");
  } finally {
    await writeFile(path.join(root!, "asr-release"), "release");
    await peerContext.close();
  }
});
