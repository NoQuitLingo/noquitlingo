import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page, type Response } from "@playwright/test";

const backendOrigin = process.env.NOQUITLINGO_CONTENT_UPLOAD_E2E_BACKEND_URL;
const fixturePath = process.env.NOQUITLINGO_CONTENT_UPLOAD_E2E_FILE;
const email =
  process.env.NOQUITLINGO_CONTENT_UPLOAD_E2E_EMAIL ?? "admin@test.com";
const password =
  process.env.NOQUITLINGO_CONTENT_UPLOAD_E2E_PASSWORD ?? "111admin@test.com";

async function createFileDataTransfer(page: Page, filePath: string) {
  const payload = await fs.readFile(filePath);
  const filename = path.basename(filePath);
  return page.evaluateHandle(
    ({ base64, name }: { base64: string; name: string }) => {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      const transfer = new DataTransfer();
      transfer.items.add(
        new File([bytes], name, { type: "application/epub+zip" }),
      );
      return transfer;
    },
    { base64: payload.toString("base64"), name: filename },
  );
}

test("uploads a dropped learning file through the real backend", async ({
  page,
}) => {
  test.setTimeout(180_000);
  test.skip(
    !backendOrigin || !fixturePath,
    "Set the content-upload backend URL and fixture path for this real-stack test.",
  );

  await page.goto("/login");
  await page.getByRole("button", { name: /Accounts & servers/i }).click();
  await page.getByRole("radio", { name: "Self-hosted server" }).click();
  await page.getByLabel("Server address").fill(backendOrigin!);
  await page.getByRole("button", { name: "Save server" }).click();
  await page
    .getByRole("button", { name: "Sign in with email", exact: true })
    .click();
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL("**/nav");
  await page.goto("/library");
  await expect(
    page.getByRole("heading", { name: "Books", exact: true }),
  ).toBeVisible();

  const absoluteFixturePath = path.isAbsolute(fixturePath!)
    ? fixturePath!
    : path.resolve(import.meta.dirname, "../../..", fixturePath!);
  const dataTransfer = await createFileDataTransfer(page, absoluteFixturePath);
  await page.dispatchEvent("body", "dragenter", { dataTransfer });

  const dropOverlay = page.getByTestId("content-upload-drop-overlay");
  await expect(dropOverlay).toBeVisible();
  await expect(dropOverlay.getByText("Release to upload")).toBeVisible();
  await expect(
    dropOverlay.getByRole("img", { name: "EPUB", exact: true }),
  ).toBeVisible();
  await expect(
    dropOverlay.getByRole("img", { name: "PDF", exact: true }),
  ).toBeVisible();

  const endpoint = `${backendOrigin}/api/content/uploads`;
  // The initial POST can already be ready, or the queue can poll for indexing.
  const responses: Response[] = [];
  page.on("response", (response) => {
    if (response.url().startsWith(endpoint)) responses.push(response);
  });
  await page.dispatchEvent("body", "dragover", { dataTransfer });
  await page.dispatchEvent("body", "drop", { dataTransfer });
  await dataTransfer.dispose();
  await expect(dropOverlay).toHaveCount(0);

  // An EPUB needs a destination only when Comics are enabled.
  const dialog = page.getByRole("dialog", { name: "Choose a category" });
  const progress = page.getByTestId("content-upload-progress");
  await expect(dialog.or(progress)).toBeVisible();
  if (await dialog.isVisible()) {
    await dialog.getByRole("radio", { name: "Books", exact: true }).check();
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
  }
  await expect(progress).toBeVisible();
  await expect(
    progress.getByText(path.basename(absoluteFixturePath)),
  ).toBeVisible();

  await expect(progress).toContainText("Files added", { timeout: 120_000 });
  await expect(progress).toContainText("1 of 1 finished");
  const submissions = responses.filter(
    (res) => res.request().method() === "POST" && res.url() === endpoint,
  );
  expect(submissions.length).toBe(1);
  const [response] = submissions;
  expect([200, 202]).toContain(response.status());
  const created = await response.json();
  expect(created.upload_id).toEqual(expect.any(String));
  const last = responses.findLast(
    (res) =>
      res.request().method() === "GET" &&
      res.url() === `${endpoint}/${created.upload_id}`,
  );
  const ready = last ? await last.json() : created;
  expect(ready).toMatchObject({
    upload_id: created.upload_id,
    content_kind: "reading",
    format: "epub",
    status: "ready",
    title: expect.any(String),
  });
  await progress.getByRole("button", { name: "Dismiss upload status" }).click();
  await expect(progress).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: `Open ${ready.title} details`,
      exact: true,
    }),
  ).toBeVisible();
});
