import { expect, type Page } from "@playwright/test";

/** Use the Books shelf's Reading picker, not the generic category chooser. */
export async function uploadReadingBook(page: Page, filePath: string) {
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Add a book", exact: true }).click(),
  ]);
  await picker.setFiles(filePath);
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
