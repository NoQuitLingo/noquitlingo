import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const backendOrigin = process.env.LUMORALINGO_CONTENT_UPLOAD_E2E_BACKEND_URL;
const fixturePath = process.env.LUMORALINGO_CONTENT_UPLOAD_E2E_FILE;
const email =
  process.env.LUMORALINGO_CONTENT_UPLOAD_E2E_EMAIL ?? "admin@test.com";
const password =
  process.env.LUMORALINGO_CONTENT_UPLOAD_E2E_PASSWORD ?? "111admin@test.com";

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
  await page.getByRole("button", { name: /open sign-in options/i }).click();
  await page.getByRole("radio", { name: "Self-hosted server" }).click();
  await page.getByLabel("Server address").fill(backendOrigin!);
  await page.getByRole("button", { name: "Save server" }).click();
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL("**/nav");
  await page.goto("/sources");
  await expect(
    page.getByRole("heading", { name: "Local Library", exact: true }),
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
    dropOverlay.getByRole("img", { name: "EPUB book" }),
  ).toBeVisible();
  await expect(
    dropOverlay.getByRole("img", { name: "PDF document" }),
  ).toBeVisible();

  const uploadResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url() === `${backendOrigin}/api/content/uploads`,
  );
  await page.dispatchEvent("body", "dragover", { dataTransfer });
  await page.dispatchEvent("body", "drop", { dataTransfer });

  await expect(dropOverlay).toHaveCount(0);
  const response = await uploadResponse;
  expect([200, 202]).toContain(response.status());

  const progress = page.getByTestId("content-upload-progress");
  await expect(progress).toBeVisible();
  await expect(
    progress.getByText(path.basename(absoluteFixturePath)),
  ).toBeVisible();

  const collapse = progress.getByRole("button", {
    name: "Hide upload details",
  });
  await collapse.click();
  await expect(
    progress.getByText(path.basename(absoluteFixturePath)),
  ).toHaveCount(0);
  await progress.getByRole("button", { name: "Show upload details" }).click();

  await expect(progress).toContainText("Files added", { timeout: 120_000 });
  await expect(progress).toContainText("Ready");
  await expect(
    progress.getByRole("button", { name: "Dismiss upload status" }),
  ).toBeVisible();
});
