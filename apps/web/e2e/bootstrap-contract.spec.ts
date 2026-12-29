import { expect, test } from "@playwright/test";

import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

test(
  "authenticated app bootstrap API contract stays covered",
  { tag: "@smoke" },
  async ({ page }) => {
    await installAuthenticatedSession(page);
    await installStrictApiMock(
      page,
      "bootstrap contract",
      async (route, url) => {
        if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
        if (await fulfillNavBootstrapRoute(route, url)) return true;
        return false;
      },
    );

    await page.goto("/nav");

    await expect(
      page.getByRole("heading", {
        name: "Learn English with books and podcasts",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Continue", exact: true }),
    ).toBeVisible();
  },
);

test("a leased session admits cached startup before /me and closes it on confirmed denial", async ({
  page,
}) => {
  await installAuthenticatedSession(page);
  let holdVerification = false;
  let verificationStarted = false;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  await installStrictApiMock(
    page,
    "cached session bootstrap",
    async (route, url) => {
      if (url.pathname === "/api/auth/me" && holdVerification) {
        verificationStarted = true;
        await blocked;
        await route.fulfill({ status: 403, json: {} });
        return true;
      }
      if (url.pathname === "/api/auth/registration-status") {
        await route.fulfill({
          status: 200,
          json: { registration_allowed: true },
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      if (await fulfillNavBootstrapRoute(route, url)) return true;
      return false;
    },
  );
  await page.goto("/nav");
  await expect(
    page.getByRole("heading", {
      name: "Learn English with books and podcasts",
      exact: true,
    }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys(localStorage).some((key) =>
          key.startsWith("auth_session_snapshot_v1:"),
        ),
      ),
    )
    .toBe(true);

  // This tests the real root auth gate, not home JSON caching/performance.
  holdVerification = true;
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => verificationStarted).toBe(true);
    await expect(
      page.getByRole("heading", {
        name: "Learn English with books and podcasts",
        exact: true,
      }),
    ).toBeVisible();
  } finally {
    release();
  }
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(
    page.getByRole("heading", {
      name: "Learn English with books and podcasts",
      exact: true,
    }),
  ).not.toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.keys(localStorage).some((key) =>
          key.startsWith("auth_session_snapshot_v1:"),
        ),
      ),
    )
    .toBe(false);
});
