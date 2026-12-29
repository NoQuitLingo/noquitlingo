import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const root = process.env.NOQUITLINGO_MANAGED_SOCIAL_PROVIDER
  ? process.env.NOQUITLINGO_MANAGED_AUDIOBOOK_FIXTURE
  : undefined;
test.skip(!root, "Run through the owned Google/Apple pytest browser node");
test.use({ trace: "off", video: "off", screenshot: "off" });
test.setTimeout(135_000);

function appEndpoint(response: { url(): string }, suffix: string) {
  return new URL(response.url()).pathname === `/api/auth/${suffix}`;
}

async function syntheticProvider(page: Page, provider: "google" | "apple") {
  await page.route(
    provider === "google"
      ? "https://accounts.google.com/o/oauth2/v2/auth?*"
      : "https://appleid.apple.com/auth/authorize?*",
    async (route) => {
      const params = new URL(route.request().url()).searchParams;
      const state = params.get("state")!;
      const callback = new URL(params.get("redirect_uri")!);
      const code = Buffer.from(
        JSON.stringify({
          nonce: params.get("nonce"),
          challenge: params.get("code_challenge"),
        }),
      ).toString("base64url");
      expect(callback.pathname).toBe(`/api/auth/social/${provider}/callback`);
      if (provider === "google")
        expect(params.get("code_challenge_method")).toBe("S256");
      else expect(params.get("response_mode")).toBe("form_post");
      const form = (approved: boolean) =>
        `<form action="${callback.href}" method="${provider === "apple" ? "post" : "get"}">
          <input type="hidden" name="state" value="${state}">
          <input type="hidden" name="${approved ? "code" : "error"}" value="${approved ? code : provider === "google" ? "access_denied" : "user_cancelled_authorize"}">
          <button>${approved ? "Approve" : "Cancel"} at ${provider}</button>
        </form>`;
      await route.fulfill({
        contentType: "text/html",
        body: form(true) + form(false),
      });
    },
  );
}

async function signIn(page: Page, provider: "Google" | "Apple") {
  await page.getByRole("button", { name: `Continue with ${provider}` }).click();
  const finish = page.waitForResponse((res) =>
    appEndpoint(res, "social/finish"),
  );
  await page
    .getByRole("button", { name: `Approve at ${provider.toLowerCase()}` })
    .click();
  const response = await finish;
  expect(response.status()).toBe(200);
  await expect(page).toHaveURL(/\/nav$/);
  return response.json();
}

test("Google and Apple complete real app sign-in, cancellation and Apple account erasure", async ({
  page,
  browser,
  request,
}) => {
  await syntheticProvider(page, "google");
  await page.goto("/login");
  const google = page.getByRole("button", { name: "Continue with Google" });
  await expect(google).toBeVisible({ timeout: 25_000 });
  await expect(
    page.getByRole("button", { name: "Continue with Apple" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Sign in with email" }),
  ).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
  await expect
    .poll(() =>
      google
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.screenshot({ path: path.join(root!, "provider-sign-in.png") });

  await google.click();
  const cancel = page.waitForResponse((res) =>
    appEndpoint(res, "social/finish"),
  );
  await page.getByRole("button", { name: "Cancel at google" }).click();
  expect((await cancel).status()).toBe(400);
  await expect(page).toHaveURL(/\/login$/);
  await expect(google).toBeEnabled();
  const googleSession = await signIn(page, "Google");
  await page.reload();
  await expect(page).toHaveURL(/\/nav$/);
  await expect
    .poll(async () =>
      (
        await request.get("/api/auth/me", {
          headers: { Authorization: `Bearer ${googleSession.access_token}` },
        })
      ).status(),
    )
    .toBe(200);

  const applePage = await browser.newPage({
    ignoreHTTPSErrors: true,
    baseURL: new URL(page.url()).origin,
  });
  try {
    await syntheticProvider(applePage, "apple");
    await applePage.goto("/login");
    const appleSession = await signIn(applePage, "Apple");
    const headers = { Authorization: `Bearer ${appleSession.access_token}` };
    const profile = await request.get("/api/auth/me", { headers });
    expect(profile.status()).toBe(200);
    expect(await profile.json()).toMatchObject({
      passwordless_provider: "apple",
      id: appleSession.user_id,
    });

    await applePage.goto("/settings");
    const name = "Delete account";
    await applePage.getByRole("button", { name, exact: true }).click();
    const dialog = applePage.getByRole("dialog", {
      name: "Permanently delete this account?",
    });
    await expect(dialog).toContainText("Sign in again to confirm.");
    await expect(dialog.getByLabel("Current password")).toHaveCount(0);
    await dialog.getByRole("button", { name, exact: true }).click();
    const deletion = applePage.waitForResponse((res) =>
      appEndpoint(res, "account-deletion"),
    );
    await applePage.getByRole("button", { name: "Approve at apple" }).click();
    expect([200, 202]).toContain((await deletion).status());
    await expect(applePage).toHaveURL(/\/login$/, { timeout: 25_000 });
    await expect
      .poll(async () =>
        (
          await request.post("/api/auth/account-deletion/status", { headers })
        ).json(),
      )
      .toMatchObject({ status: "complete" });
    expect((await request.get("/api/auth/me", { headers })).status()).not.toBe(
      200,
    );
  } finally {
    await applePage.close();
  }
});
