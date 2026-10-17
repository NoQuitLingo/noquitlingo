import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// Real local FastAPI, SQL and file storage; never point at a personal backend.
const root = process.env.LUMORALINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(!root, "Run the Python-owned local backend fixture");
test.use({ trace: "off", video: "off", screenshot: "off" });
test.setTimeout(180_000);

async function signIn(
  page: Page,
  account: { email: string; password: string },
) {
  await page.locator('input[type="email"]').fill(account.email);
  await page.locator('input[type="password"]').fill(account.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL("**/nav");
}
async function upload(page: Page, filename: string) {
  await page.goto("/library");
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add files", exact: true }).click();
  await (await picker).setFiles(path.join(root!, filename));
  const progress = page.getByTestId("content-upload-progress");
  await expect(progress).toContainText("1 of 1 finished", { timeout: 90_000 });
  await progress
    .getByRole("button", { name: "Dismiss upload status", exact: true })
    .click();
}
async function localCounts(page: Page, scope: string) {
  return page.evaluate(async (scope) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("lumoralingo-client-data");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const result: Record<string, number> = {};
      for (const name of ["records", "operations", "checkpoints"]) {
        result[name] = await new Promise<number>((resolve, reject) => {
          const request = db.transaction(name).objectStore(name).getAll();
          request.onsuccess = () =>
            resolve(request.result.filter((row) => row.scope === scope).length);
          request.onerror = () => reject(request.error);
        });
      }
      return result;
    } finally {
      db.close();
    }
  }, scope);
}

test("permanent deletion clears only the selected account and preserves another account's shared book", async ({
  page,
  request,
}) => {
  const fixture = JSON.parse(
    await readFile(path.join(root!, "reading-fixture.json"), "utf8"),
  );
  const accounts = [];
  for (const name of ["keep", "erase"]) {
    const nonce = randomUUID();
    const credentials = {
      email: `account-${name}-${nonce}@example.com`,
      username: `${name}-${nonce.slice(0, 8)}`,
      password: `${nonce}!Aa9`,
    };
    expect(
      (
        await request.post("/api/auth/register", { data: credentials })
      ).status(),
    ).toBe(201);
    const login = await request.post("/api/auth/login", { data: credentials });
    expect(login.status()).toBe(200);
    const tokens = await login.json();
    const headers = { Authorization: `Bearer ${tokens.access_token}` };
    const me = await request.get("/api/auth/me", { headers });
    accounts.push({
      ...credentials,
      tokens,
      headers,
      subject: String((await me.json()).id),
    });
  }
  const [bob, alice] = accounts;
  await page.goto("/login");
  await signIn(page, bob);
  await upload(page, fixture.filename);
  await expect(
    page.getByRole("button", {
      name: `Open ${fixture.title} details`,
      exact: true,
    }),
  ).toBeVisible();
  await page.goto("/settings");
  await page.getByRole("button", { name: "Add Account", exact: true }).click();
  await signIn(page, alice);
  await upload(page, fixture.filename);
  await expect(
    page.getByRole("button", {
      name: `Open ${fixture.title} details`,
      exact: true,
    }),
  ).toBeVisible();
  const registry = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("auth_account_registry_v1")!),
  );
  const bobProfile = registry.accounts.find(
    (account: { email: string }) => account.email === bob.email,
  );
  const aliceProfile = registry.accounts.find(
    (account: { email: string }) => account.email === alice.email,
  );
  expect(bobProfile).toBeTruthy();
  expect(aliceProfile).toBeTruthy();
  const bobScope = JSON.stringify([bobProfile.backendBaseUrl, bobProfile.id]);
  const aliceScope = JSON.stringify([
    aliceProfile.backendBaseUrl,
    aliceProfile.id,
  ]);
  await expect
    .poll(async () => (await localCounts(page, aliceScope)).records)
    .toBeGreaterThan(0);
  await expect
    .poll(async () => (await localCounts(page, bobScope)).records)
    .toBeGreaterThan(0);
  const catalog = await request.get("/api/content/catalog/epub", {
    headers: bob.headers,
  });
  const book = (await catalog.json()).items.find(
    (item: { title: string }) => item.title === fixture.title,
  );
  const unitsResponse = await request.get(
    `/api/content/units/epub/${encodeURIComponent(book.id)}`,
    { headers: bob.headers },
  );
  const sourceId = (await unitsResponse.json()).units[0].source_id;
  const coreUrl = `/api/content/reading/core?${new URLSearchParams({ source_id: sourceId, include_sentences: "false" })}`;
  const before = await request.get(coreUrl, { headers: bob.headers });
  expect(before.status()).toBe(200);
  const original = await before.body();

  await page.goto("/settings");
  const action = page.getByRole("button", {
    name: "Permanently delete online account",
    exact: true,
  });
  await action.click();
  let dialog = page.getByRole("dialog", {
    name: "Permanently delete this account?",
    exact: true,
  });
  await expect(dialog).toContainText(alice.email);
  await expect(dialog).toContainText(aliceProfile.backendBaseUrl);
  await page.screenshot({
    path: path.join(root!, "account-deletion-confirmation.png"),
    fullPage: true,
  });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(
    (await request.get("/api/auth/me", { headers: alice.headers })).status(),
  ).toBe(200);
  await action.click();
  dialog = page.getByRole("dialog", {
    name: "Permanently delete this account?",
    exact: true,
  });
  await dialog
    .getByLabel("Current password", { exact: true })
    .fill("WrongPassword123!");
  await dialog
    .getByRole("button", {
      name: "Permanently delete online account",
      exact: true,
    })
    .click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "The current password is incorrect.",
  );
  expect(
    (await request.get("/api/auth/me", { headers: alice.headers })).status(),
  ).toBe(200);
  await dialog
    .getByLabel("Current password", { exact: true })
    .fill(alice.password);
  await dialog
    .getByRole("button", {
      name: "Permanently delete online account",
      exact: true,
    })
    .click();
  await page.waitForURL("**/login", { timeout: 45_000 });
  expect(await localCounts(page, aliceScope)).toEqual({
    records: 0,
    operations: 0,
    checkpoints: 0,
  });
  expect((await localCounts(page, bobScope)).records).toBeGreaterThan(0);
  const afterRegistry = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("auth_account_registry_v1")!),
  );
  expect(
    afterRegistry.accounts.map((account: { email: string }) => account.email),
  ).toEqual([bob.email]);
  expect(
    afterRegistry.tokensByAccountId[bobProfile.id].accessToken,
  ).toBeTruthy();
  const owners = await page.evaluate(
    () => JSON.parse(localStorage.getItem("auth_account_owners_v1")!).owners,
  );
  expect(
    owners.some(
      (owner: { subject: string }) => owner.subject === alice.subject,
    ),
  ).toBe(false);
  expect(
    owners.some((owner: { subject: string }) => owner.subject === bob.subject),
  ).toBe(true);
  for (const token of [alice.tokens.access_token, alice.tokens.refresh_token]) {
    const status = await request.post("/api/auth/account-deletion/status", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(status.status()).toBe(200);
    await expect
      .poll(
        async () =>
          (
            await (
              await request.post("/api/auth/account-deletion/status", {
                headers: { Authorization: `Bearer ${token}` },
              })
            ).json()
          ).status,
      )
      .toBe("complete");
  }
  expect(
    (await request.get("/api/auth/me", { headers: alice.headers })).status(),
  ).toBe(403);
  expect(
    (
      await request.post("/api/auth/refresh", {
        data: { refresh_token: alice.tokens.refresh_token },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.post("/api/auth/login", {
        data: { email: alice.email, password: alice.password },
      })
    ).status(),
  ).toBe(401);
  const kept = await request.get(coreUrl, { headers: bob.headers });
  expect(kept.status()).toBe(200);
  expect(await kept.body()).toEqual(original);
  expect(
    (
      await request.post("/api/auth/register", {
        data: { email: alice.email, password: alice.password },
      })
    ).status(),
  ).toBe(201);
  const fresh = await request.post("/api/auth/login", {
    data: { email: alice.email, password: alice.password },
  });
  const freshToken = (await fresh.json()).access_token;
  const newMe = await request.get("/api/auth/me", {
    headers: { Authorization: `Bearer ${freshToken}` },
  });
  expect(String((await newMe.json()).id)).not.toBe(alice.subject);
  await page.screenshot({
    path: path.join(root!, "account-deletion-complete.png"),
    fullPage: true,
  });
});
