import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type Request,
} from "@playwright/test";
import { removeLibraryEntryThroughUi } from "./helpers/libraryRemoval";

// Fresh Python-owned App/SQLite/roots/accounts; no API or reader response mocks.
const root = process.env.LUMORALINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(!root, "Run tests/e2e/test_managed_audiobook_browser.py");
test.use({ trace: "off", video: "off", screenshot: "off" });
test.setTimeout(150_000);

type Headers = Record<string, string>;
async function json(request: APIRequestContext, url: string, headers: Headers) {
  const response = await request.get(url, { headers });
  expect(response.status(), new URL(url, "http://fixture").pathname).toBe(200);
  return response.json();
}
async function upload(page: Page, filename: string) {
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add files", exact: true }).click();
  await (await picker).setFiles(path.join(root!, filename));
  // Books has already selected Reading, including for an ambiguous EPUB.
  await expect(
    page.getByRole("dialog", { name: "Choose a category", exact: true }),
  ).toHaveCount(0);
  const progress = page.getByTestId("content-upload-progress");
  await expect(progress).toContainText("Files added", { timeout: 90_000 });
  await expect(progress).toContainText("1 of 1 finished");
  await progress
    .getByRole("button", { name: "Dismiss upload status", exact: true })
    .click();
}

test("Books removal is account-only and explicit reimport retains reading identity and progress", async ({
  page,
  request,
}) => {
  const fixture = JSON.parse(
    await readFile(path.join(root!, "reading-fixture.json"), "utf8"),
  ) as { title: string; filename: string };
  const nonce = randomUUID();
  const credentials = {
    email: `managed-reading-${nonce}@example.com`,
    username: `reading-${nonce.slice(0, 8)}`,
    password: `${nonce}!Aa9`,
  };
  expect(
    (await request.post("/api/auth/register", { data: credentials })).status(),
  ).toBe(201);
  const login = await request.post("/api/auth/login", { data: credentials });
  expect(login.status()).toBe(200);
  const { access_token } = await login.json();
  const headers = { Authorization: `Bearer ${access_token}` };
  await page.goto("/login");
  await page.locator('input[type="email"]').fill(credentials.email);
  await page.locator('input[type="password"]').fill(credentials.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL("**/nav");
  await page.goto("/library");
  await upload(page, fixture.filename);

  const card = page.getByRole("button", {
    name: `Open ${fixture.title} details`,
    exact: true,
  });
  await expect(card).toBeVisible();
  const catalog = await json(request, "/api/content/catalog/epub", headers);
  const book = catalog.items.find(
    (item: { title: string }) => item.title === fixture.title,
  );
  expect(book).toBeTruthy();
  const unitsPath = `/api/content/units/epub/${encodeURIComponent(book.id)}`;
  const units = await json(request, unitsPath, headers);
  const unit = units.units.find(
    (candidate: { sentence_count: number }) => candidate.sentence_count > 2,
  );
  expect(unit).toBeTruthy();
  const sourceId: string = unit.source_id;
  const corePath = `/api/content/reading/core?${new URLSearchParams({ source_id: sourceId, include_sentences: "false" })}`;
  const coreResponse = await request.get(corePath, { headers });
  expect(coreResponse.status()).toBe(200);
  const etag = coreResponse.headers().etag;
  expect(etag).toBeTruthy();
  const core = await coreResponse.json();
  const progressPath = `/api/content/progress?${new URLSearchParams({ source_type: "epub", source_id: sourceId })}`;
  // Create an owned server bookmark through the public conditional protocol.
  // This setup is API-driven; the removal and reimport below are real UI actions.
  const basis = await json(
    request,
    `/api/content/progress/resolve?${new URLSearchParams({ source_type: "epub", source_id: sourceId, anchor_kind: "sentence", anchor_index: "2" })}`,
    headers,
  );
  const saved = await request.post("/api/content/progress/replay", {
    headers,
    data: {
      source_type: "epub",
      source_id: sourceId,
      anchor: { kind: "sentence", index: 2 },
      document_revision: basis.document_revision,
      content_version: basis.content_version,
      progress_version: basis.progress_version,
    },
  });
  expect(saved.status()).toBe(200);
  expect((await json(request, progressPath, headers)).anchor).toEqual({
    kind: "sentence",
    index: 2,
  });

  // Restoring a centered bookmark exposes earlier prose, but simply opening
  // and leaving the reader must not save that layout-driven position.
  const progressWrites: number[] = [];
  const observeProgress = (request: Request) => {
    if (
      request.method() === "PUT" &&
      new URL(request.url()).pathname === "/api/content/progress"
    )
      progressWrites.push(request.postDataJSON()?.anchor?.index);
  };
  page.on("request", observeProgress);
  await page.goto(`/reading?source_id=${encodeURIComponent(sourceId)}`);
  await expect(
    page.locator('[data-sentence-idx="2"]').first(),
  ).toBeInViewport();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.locator("[data-sentence-idx]")).toHaveCount(0);
  expect((await json(request, progressPath, headers)).anchor).toEqual({
    kind: "sentence",
    index: 2,
  });
  expect(progressWrites).toEqual([]);
  page.off("request", observeProgress);
  await page.goto("/library");
  await card.click();
  await expect(
    page.getByRole("heading", { name: fixture.title, exact: true }),
  ).toBeVisible();
  await removeLibraryEntryThroughUi({
    page,
    kind: "reading",
    itemId: book.id,
    title: fixture.title,
    open: () =>
      page
        .getByLabel(`Remove ${fixture.title} from your library`, {
          exact: true,
        })
        .click(),
  });
  // No reload/refresh/navigation helper after mutation: the detail must close
  // and the existing shelf owner must retire its removed row by itself.
  await expect(
    page.getByRole("heading", { name: fixture.title, exact: true }),
  ).toHaveCount(0);
  await expect(card).toHaveCount(0);
  expect(
    (await json(request, "/api/content/catalog/epub", headers)).items,
  ).toEqual([]);
  expect(
    (
      await request.get(corePath, {
        headers: { ...headers, "If-None-Match": etag },
      })
    ).status(),
  ).toBe(404);
  expect((await request.get(progressPath, { headers })).status()).toBe(404);

  await upload(page, fixture.filename);
  await expect(card).toBeVisible();
  expect(
    (await json(request, "/api/content/catalog/epub", headers)).items.map(
      (item: { id: string }) => item.id,
    ),
  ).toEqual([book.id]);
  const restoredUnits = await json(request, unitsPath, headers);
  expect(
    restoredUnits.units.map(
      (candidate: { source_id: string }) => candidate.source_id,
    ),
  ).toEqual(
    units.units.map((candidate: { source_id: string }) => candidate.source_id),
  );
  expect((await json(request, corePath, headers)).metadata.artifact_key).toBe(
    core.metadata.artifact_key,
  );
  expect((await json(request, progressPath, headers)).anchor).toEqual({
    kind: "sentence",
    index: 2,
  });
});
