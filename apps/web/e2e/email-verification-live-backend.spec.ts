import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";

const root = process.env.LUMORALINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(
  !root,
  "Run through the owned email-verification pytest browser node",
);
test.use({ trace: "off", video: "off", screenshot: "off" });
test.setTimeout(120_000);

test("real Account settings code confirmation persists across readers and reload", async ({
  page,
  request,
}) => {
  const observations: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === "/api/auth/email-verification/status")
      observations.push({ phase: "request", path: pathname, at: Date.now() });
  });
  page.on("response", async (response) => {
    const pathname = new URL(response.url()).pathname;
    if (
      !["/api/auth/me", "/api/auth/email-verification/status"].includes(
        pathname,
      )
    )
      return;
    const data = await response.json().catch(() => ({}));
    observations.push({
      path: pathname,
      at: Date.now(),
      status: response.status(),
      verified: data.is_verified,
      available: data.available,
      error: data.error,
    });
  });
  const nonce = randomUUID();
  const credentials = {
    email: `verify-${nonce}@example.com`,
    password: `${nonce}!Aa9`,
    username: `verify-${nonce.slice(0, 8)}`,
  };
  expect(
    (await request.post("/api/auth/register", { data: credentials })).status(),
  ).toBe(201);
  const login = await request.post("/api/auth/login", { data: credentials });
  expect(login.status()).toBe(200);
  const { access_token } = await login.json();
  const headers = { Authorization: `Bearer ${access_token}` };
  expect(
    (await (await request.get("/api/auth/me", { headers })).json()).is_verified,
  ).toBe(false);

  await page.goto("/login");
  await page
    .getByRole("textbox", { name: "Email address", exact: true })
    .fill(credentials.email);
  await page.getByLabel("Password", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL("**/nav");
  // Unverified accounts still reach the ordinary learning application.
  // Capability discovery is an authenticated, bounded async read. Wait for that
  // actual readiness signal rather than racing the generic 5s DOM assertion.
  const statusReady = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      "/api/auth/email-verification/status",
    { timeout: 16_000 },
  );
  await page.goto("/settings");
  const send = page.getByRole("button", { name: "Send code", exact: true });
  try {
    const status = await statusReady;
    expect(await status.json()).toMatchObject({
      available: true,
      is_verified: false,
    });
    await expect(send).toBeVisible();
  } catch (error) {
    await writeFile(
      path.join(root!, "email-verification-observations.json"),
      JSON.stringify(observations, null, 2),
    );
    await page.screenshot({
      path: path.join(root!, "email-verification-failed.png"),
    });
    throw error;
  }
  await send.click();
  await expect(
    page.getByText("Check your email for a six-digit code.", { exact: true }),
  ).toBeVisible();
  await expect(send).toBeDisabled();
  const message = JSON.parse(
    await readFile(path.join(root!, "email-message.json"), "utf8"),
  );
  expect(message.to).toEqual([credentials.email]);
  expect(message.from).toBe("LumoraLingo <no-reply@auth.example.com>");
  const code = /code is ([0-9]{6})\./.exec(message.text)?.[1];
  expect(code).toBeTruthy();
  const input = page.getByLabel("Verification code", { exact: true });
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
  await input.fill(wrong);
  await page.getByRole("button", { name: "Verify email", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "This code is invalid or expired.",
  );
  await page.screenshot({
    path: path.join(root!, "email-code-entry.png"),
    fullPage: false,
  });
  await input.fill(code!);
  await page.getByRole("button", { name: "Verify email", exact: true }).click();
  await expect(page.getByText("Email verified", { exact: true })).toBeVisible();
  expect(
    (await (await request.get("/api/auth/me", { headers })).json()).is_verified,
  ).toBe(true);
  await page.reload();
  await expect(page.getByText("Email verified", { exact: true })).toBeVisible();
  await writeFile(
    path.join(root!, "email-verification-observations.json"),
    JSON.stringify(observations, null, 2),
  );
  await page.screenshot({
    path: path.join(root!, "email-verified.png"),
    fullPage: false,
  });
});
