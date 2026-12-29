import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const root = process.env.NOQUITLINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(
  !root,
  "Run through the owned email-verification pytest browser node",
);
test.use({ trace: "off", video: "off", screenshot: "off" });
// Allow for cold Vite loads and the second browser context.
test.setTimeout(190_000);

const homePaths = ["/api/content/continue", "/api/content/source-summary"];
const observedPaths = new Set([
  "/api/auth/register",
  "/api/auth/login",
  "/api/auth/me",
  "/api/auth/email-verification/status",
  "/api/auth/email-verification/send",
  "/api/auth/email-verification/confirm",
  ...homePaths,
]);

test("signup verifies email and opens Home without a reload or retry", async ({
  page,
  browser,
}) => {
  const observations: Array<Record<string, unknown>> = [];
  const pageErrors: string[] = [];
  const prematureHomeReads: string[] = [];
  const documents: Record<string, string[]> = {};
  let acceptedVerification = false;
  function observe(target: Page, visit: string) {
    documents[visit] = [];
    target.on("request", (request) => {
      if (
        request.isNavigationRequest() &&
        request.frame() === target.mainFrame()
      ) {
        const { pathname } = new URL(request.url());
        documents[visit].push(pathname);
        observations.push({ visit, document: pathname, at: Date.now() });
      }
    });
    if (visit === "signup") {
      target.on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (!acceptedVerification && homePaths.includes(pathname))
          prematureHomeReads.push(pathname);
      });
    }
    target.on("pageerror", (error) => {
      pageErrors.push(error.name);
      observations.push({ visit, error: error.name, at: Date.now() });
    });
    target.on("response", (response) => {
      const { pathname } = new URL(response.url());
      if (
        visit === "signup" &&
        pathname === "/api/auth/email-verification/confirm" &&
        response.ok()
      ) {
        acceptedVerification = true;
      }
      if (observedPaths.has(pathname))
        observations.push({
          visit,
          path: pathname,
          status: response.status(),
          at: Date.now(),
        });
    });
  }
  observe(page, "signup");
  const assertHomeReady = async (target: Page, visit: string) => {
    await expect(target).toHaveURL(/\/nav$/);
    await expect(
      target.getByRole("heading", {
        name: "Learn English with books and podcasts",
      }),
    ).toBeVisible({
      timeout: 25_000,
    });
    await expect(target.getByText("Home unavailable")).toHaveCount(0);
    await expect(target.getByText("NoQuitLingo needs to reload")).toHaveCount(
      0,
    );
    for (const pathname of homePaths) {
      expect(observations).toContainEqual(
        expect.objectContaining({ visit, path: pathname, status: 200 }),
      );
    }
  };

  const nonce = randomUUID();
  const email = `verify-${nonce.slice(0, 8)}@example.com`;
  const password = `${nonce}!Aa9`;
  try {
    await page.goto("/register");
    await expect(
      page.getByRole("heading", { name: "Create account" }),
    ).toBeVisible();
    const create = page.getByRole("button", { name: "Create account" });
    await expect(create).toBeEnabled();
    await page.screenshot({
      path: path.join(root!, "signup-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: path.join(root!, "signup-narrow.png"),
      fullPage: true,
    });
    await page.getByLabel("Email *").fill(email);
    await page.getByLabel("Password *", { exact: true }).fill(password);
    await page.getByLabel("Confirm password *", { exact: true }).fill(password);
    await create.click();

    await expect(page).toHaveURL(/\/nav$/);
    await expect(
      page.getByRole("heading", { name: "Verify your email" }),
    ).toBeVisible({ timeout: 16_000 });
    const instructions = page.getByText(/^Enter the 6-digit code sent to/);
    await expect(instructions).toContainText(email);
    await expect(page.getByText(email, { exact: false })).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: "Log out", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Back to sign in" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: "Learn English with books and podcasts",
      }),
    ).toHaveCount(0);
    await page.screenshot({
      path: path.join(root!, "verification-narrow.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.screenshot({
      path: path.join(root!, "verification-desktop.png"),
      fullPage: true,
    });

    const delivery = JSON.parse(
      await readFile(path.join(root!, "email-message.json"), "utf8"),
    );
    expect(delivery.to).toEqual([email]);
    expect(delivery.from).toBe("NoQuitLingo <no-reply@auth.example.com>");
    const code = /code is ([0-9]{6})\./.exec(delivery.text)?.[1];
    expect(Boolean(code), "local mail capture contains a six-digit code").toBe(
      true,
    );
    const input = page.getByLabel("Verification code", { exact: true });
    const verify = page.getByRole("button", { name: /^Verify email/ });
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    await input.fill(wrong);
    await verify.click();
    await expect(page.getByRole("alert")).toContainText(
      "This code is invalid or expired.",
    );
    await expect(page.getByText(/Guesses remaining/)).toHaveCount(0);
    await expect(verify).toBeEnabled();
    await input.fill(code!);
    await verify.click();
    await assertHomeReady(page, "signup");
    expect(prematureHomeReads).toEqual([]);

    // A separate browser context proves the backend retained verification and
    // exercises the cold sign-in → Home handoff independently of signup.
    const nextVisit = await browser.newPage({
      baseURL: new URL(page.url()).origin,
    });
    observe(nextVisit, "sign-in");
    try {
      await nextVisit.goto("/login");
      await nextVisit
        .getByRole("button", { name: "Sign in with email", exact: true })
        .click();
      await nextVisit
        .getByRole("textbox", { name: "Email address", exact: true })
        .fill(email);
      await nextVisit.getByLabel("Password", { exact: true }).fill(password);
      await nextVisit
        .getByRole("button", { name: "Sign in", exact: true })
        .click();
      await assertHomeReady(nextVisit, "sign-in");
      await nextVisit.screenshot({
        path: path.join(root!, "signed-in-home.png"),
      });
    } finally {
      await nextVisit.close();
    }
    expect(documents).toEqual({ signup: ["/register"], "sign-in": ["/login"] });
    expect(pageErrors).toEqual([]);
  } finally {
    await writeFile(
      path.join(root!, "email-verification-observations.json"),
      JSON.stringify(observations, null, 2),
    );
  }
});
