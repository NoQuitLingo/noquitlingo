import { expect, test, type Page, type Route } from "@playwright/test";

const smokeUser = {
  id: "smoke-user",
  email: "smoke@example.com",
  username: "smoke",
  role: "user",
  is_active: true,
  created_at: "2026-05-09T00:00:00.000Z",
};

async function fulfillJson(route: Route, json: unknown) {
  await route.fulfill({ json });
}

async function mockLoginApis(page: Page) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }

    if (url.pathname === "/api/auth/registration-status") {
      await fulfillJson(route, { registration_allowed: true });
      return;
    }
    if (url.pathname === "/api/logs") {
      await route.fulfill({ status: 204 });
      return;
    }
    if (url.pathname === "/api/settings/wordbooks/active-words") {
      await fulfillJson(route, { words: [] });
      return;
    }

    throw new Error(`Unhandled login smoke API route: ${url.pathname}`);
  });
}

async function mockAuthenticatedNavApis(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("access_token", "smoke-token");
    window.localStorage.setItem(
      "token_expiry",
      String(Date.now() + 60 * 60 * 1000),
    );
  });

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }

    switch (url.pathname) {
      case "/api/auth/me":
        await fulfillJson(route, smokeUser);
        return;
      case "/api/content/continue":
      case "/api/subscriptions":
      case "/api/downloads":
      case "/api/content/catalog/epub":
      case "/api/content/catalog/comic":
        await fulfillJson(route, { items: [] });
        return;
      case "/api/podcast/feeds":
        await fulfillJson(route, []);
        return;
      case "/api/logs":
        await route.fulfill({ status: 204 });
        return;
      case "/api/settings/wordbooks/active-words":
        await fulfillJson(route, { words: [] });
        return;
      default:
        throw new Error(`Unhandled nav smoke API route: ${url.pathname}`);
    }
  });
}

test("login page loads", async ({ page }) => {
  await mockLoginApis(page);

  await page.goto("/login");

  await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
});

test("authenticated nav shell loads", async ({ page }) => {
  await mockAuthenticatedNavApis(page);

  await page.goto("/nav");

  await expect(page.getByText("Continue Learning")).toBeVisible();
  await expect(page.getByText("Explore Collections")).toBeVisible();
});
