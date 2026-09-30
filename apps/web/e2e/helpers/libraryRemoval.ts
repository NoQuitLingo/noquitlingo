import { expect, type Page, type Request } from "@playwright/test";

/** Actual UI command against the Python-owned backend, never API interception. */
export async function removeLibraryEntryThroughUi({
  page,
  kind,
  itemId,
  title,
  open,
}: {
  page: Page;
  kind: "reading" | "comic" | "audiobook";
  itemId: string;
  title: string;
  open: () => Promise<unknown>;
}) {
  const endpoint = `/api/content/library-entries/${kind}/${encodeURIComponent(itemId)}`;
  const commands: Request[] = [];
  const observe = (request: Request) => {
    if (
      request.method() === "DELETE" &&
      new URL(request.url()).pathname === endpoint
    )
      commands.push(request);
  };
  page.on("request", observe);
  const dialog = page.getByRole("dialog", {
    name: "Remove from your library?",
    exact: true,
  });
  try {
    await open();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(title);
    await expect(dialog).toContainText("on this account");
    await expect(dialog).toContainText(
      "Your notes, progress, and review history will stay.",
    );
    await expect(dialog).toContainText(
      "Other accounts and device downloads are not affected.",
    );
    expect(commands).toHaveLength(0);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(commands, "Cancel must not send a removal command").toHaveLength(0);

    await open();
    const [response] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "DELETE" &&
          new URL(response.url()).pathname === endpoint,
      ),
      dialog.getByRole("button", { name: "Remove", exact: true }).click(),
    ]);
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      kind,
      item_id: itemId,
      status: "removed",
      learning_data_retained: true,
    });
    await expect(dialog).toHaveCount(0);
    expect(commands).toHaveLength(1);
  } finally {
    page.off("request", observe);
  }
}
