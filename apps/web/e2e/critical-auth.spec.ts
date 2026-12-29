import { expect, test, type Page, type Route } from "@playwright/test";
import {
  e2eUser,
  fulfillCommonAuthenticatedRoute,
  fulfillJson,
  fulfillNavBootstrapRoute,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";

async function fulfillPasswordSignInDiscovery(route: Route, url: URL) {
  if (
    route.request().method() !== "GET" ||
    url.pathname !== "/api/auth/social/providers" ||
    url.search !== "?channel=web"
  )
    return false;
  await fulfillJson(route, { providers: [] });
  return true;
}

async function mockLoginFlowApis(page: Page) {
  const loginRequests: Array<Record<string, unknown>> = [];
  const accessToken = `header.${Buffer.from(JSON.stringify({ sub: "42", exp: 4102444800 })).toString("base64url")}.signature`;

  await installStrictApiMock(page, "critical login", async (route, url) => {
    if (await fulfillPasswordSignInDiscovery(route, url)) return true;

    if (url.pathname === "/api/auth/registration-status") {
      await fulfillJson(route, { registration_allowed: true });
      return true;
    }

    if (url.pathname === "/api/auth/login") {
      loginRequests.push(await readJsonBody(route));
      await fulfillJson(route, {
        access_token: accessToken,
        refresh_token: "critical-refresh-token",
        expires_in: 3600,
      });
      return true;
    }

    if (url.pathname === "/api/auth/me") {
      // Match the actual Python UserResponse.id integer wire contract.
      await fulfillJson(route, { ...e2eUser, id: 42 });
      return true;
    }

    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillNavBootstrapRoute(route, url)) return true;

    return false;
  });

  return { loginRequests };
}

async function mockLoginFailureApis(page: Page) {
  const loginRequests: Array<Record<string, unknown>> = [];

  await installStrictApiMock(
    page,
    "critical login failure",
    async (route, url) => {
      if (await fulfillPasswordSignInDiscovery(route, url)) return true;

      if (url.pathname === "/api/auth/registration-status") {
        await fulfillJson(route, { registration_allowed: true });
        return true;
      }

      if (url.pathname === "/api/auth/login") {
        loginRequests.push(await readJsonBody(route));
        await fulfillJson(
          route,
          {
            error: "auth.authentication_required",
            message: "Sign-in is required.",
            params: {},
            retryable: false,
            request_id: "e2e-login-failure",
          },
          401,
        );
        return true;
      }

      // The anonymous shell reads preferences/highlights too. Reuse their
      // canonical replies, but do not admit authenticated routes or writes.
      const method = route.request().method();
      if (
        !url.search &&
        ((method === "GET" &&
          [
            "/api/settings/preferences",
            "/api/settings/wordbooks/active-entries",
          ].includes(url.pathname)) ||
          (method === "POST" && url.pathname === "/api/logs"))
      ) {
        return fulfillCommonAuthenticatedRoute(route, url);
      }

      return false;
    },
  );

  return { loginRequests };
}

async function mockRegisterFlowApis(page: Page) {
  const registerRequests: Array<Record<string, unknown>> = [];
  const loginRequests: Array<Record<string, unknown>> = [];
  const registeredUser = {
    ...e2eUser,
    id: 43,
    email: "new-reader@example.com",
    username: "new-reader",
  };
  const accessToken = `header.${Buffer.from(JSON.stringify({ sub: "43", exp: 4102444800 })).toString("base64url")}.signature`;

  await installStrictApiMock(page, "critical register", async (route, url) => {
    if (url.pathname === "/api/auth/registration-status") {
      await fulfillJson(route, { registration_allowed: true });
      return true;
    }

    if (url.pathname === "/api/auth/register") {
      registerRequests.push(await readJsonBody(route));
      await fulfillJson(route, registeredUser);
      return true;
    }

    if (url.pathname === "/api/auth/login") {
      loginRequests.push(await readJsonBody(route));
      await fulfillJson(route, {
        access_token: accessToken,
        refresh_token: "critical-register-refresh-token",
        expires_in: 3600,
      });
      return true;
    }

    if (url.pathname === "/api/auth/me") {
      await fulfillJson(route, registeredUser);
      return true;
    }

    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillNavBootstrapRoute(route, url)) return true;

    return false;
  });

  return { loginRequests, registerRequests };
}

test(
  "protected Reading route redirects to login and resumes after sign-in",
  { tag: "@smoke" },
  async ({ page }) => {
    const { loginRequests } = await mockLoginFlowApis(page);

    await page.goto("/reading");

    await expect(
      page.getByRole("heading", { name: "Welcome", exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
    await page
      .getByRole("button", { name: "Sign in with email", exact: true })
      .click();

    await page.getByLabel("Email Address").fill("reader@example.com");
    await page.getByLabel("Password", { exact: true }).fill("secret123");
    await page.getByRole("button", { name: /^sign in$/i }).click();

    await expect(page).toHaveURL(/\/reading(?:\?|$)/);
    await expect(page.getByText("No articles available")).toBeVisible();
    expect(loginRequests).toHaveLength(1);
    expect(loginRequests[0]).toMatchObject({
      email: "reader@example.com",
      password: "secret123",
    });
  },
);

test("login failure keeps the user on the login page with server feedback", async ({
  page,
}) => {
  const { loginRequests } = await mockLoginFailureApis(page);

  await page.goto("/login");
  await page
    .getByRole("button", { name: "Sign in with email", exact: true })
    .click();
  await page.getByLabel("Email Address").fill("reader@example.com");
  await page.getByLabel("Password", { exact: true }).fill("wrong-password");
  await page.getByRole("button", { name: /^sign in$/i }).click();

  await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
  await expect(page.getByLabel("Email Address")).toHaveValue(
    "reader@example.com",
  );
  await expect(page).toHaveURL(/\/login/);
  expect(loginRequests).toEqual([
    {
      email: "reader@example.com",
      password: "wrong-password",
    },
  ]);
});

test("development log bridge sends bounded diagnostics over the real browser transport", async ({
  page,
}) => {
  await mockLoginFailureApis(page);
  const payloads: Array<Record<string, unknown>> = [];
  await page.route("**/api/logs", async (route) => {
    expect(route.request().method()).toBe("POST");
    payloads.push(route.request().postDataJSON());
    await fulfillJson(route, { status: "ok" });
  });
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: "Welcome", exact: true }),
  ).toBeVisible();
  const sent = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === "/api/logs" &&
      request.postDataJSON()?.message === "client.action_failure",
  );
  await page.evaluate(() => {
    console.error(
      "private content https://secret.example.test/token",
      new Error("private crash"),
    );
    console.warn("[client.action_failure]", {
      event: "client.action_failure",
      operation: "browser.lookup",
      severity: "warning",
      category: "network",
      status: 503,
      code: "unavailable",
      errorName: "TypeError",
      message: "private content",
      stack: "private stack",
      url: "https://secret.example.test/token",
    });
  });
  const request = await sent;
  expect(request.headers()["content-type"]).toContain("application/json");
  expect(request.postDataJSON()).toMatchObject({
    level: "warn",
    message: "client.action_failure",
    category: "general",
    data: {
      operation: "browser.lookup",
      severity: "warning",
      failureCategory: "network",
      status: "503",
      code: "unavailable",
      errorName: "TypeError",
    },
  });
  const unhandled = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === "/api/logs" &&
      request.postDataJSON()?.message === "client.unhandled_error",
  );
  await page.evaluate(() => {
    window.dispatchEvent(
      new ErrorEvent("error", {
        error: new TypeError("private crash"),
        message: "private crash",
        filename: "https://secret.example.test/token",
      }),
    );
  });
  expect((await unhandled).postDataJSON()).toMatchObject({
    level: "error",
    category: "lifecycle",
    message: "client.unhandled_error",
    data: { errorName: "TypeError" },
  });
  await expect.poll(() => payloads.length).toBe(3);
  expect(payloads.map((payload) => payload.message)).toEqual([
    "client.log_bridge_initialized",
    "client.action_failure",
    "client.unhandled_error",
  ]);
  expect(JSON.stringify(payloads)).not.toMatch(/private|secret\.example|stack/);
});

test("registration creates an account and enters the authenticated nav shell", async ({
  page,
}) => {
  const { loginRequests, registerRequests } = await mockRegisterFlowApis(page);

  await page.goto("/register");

  await expect(
    page.getByRole("heading", { name: "Create account", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Email *").fill("new-reader@example.com");
  await page.getByLabel("Username (optional)").fill("new-reader");
  await page.locator("#password").fill("Secure123!");
  await page.locator("#confirmPassword").fill("Secure123!");
  await page.getByRole("button", { name: "Create Account" }).click();

  await expect(page).toHaveURL(/\/nav/);
  await expect(
    page.getByRole("heading", {
      name: "Learn English with books and podcasts",
      exact: true,
    }),
  ).toBeVisible();
  expect(registerRequests).toEqual([
    {
      email: "new-reader@example.com",
      password: "Secure123!",
      username: "new-reader",
      turnstile_token: null,
      terms_version: "1.0",
    },
  ]);
  expect(loginRequests).toEqual([
    {
      email: "new-reader@example.com",
      password: "Secure123!",
    },
  ]);
});
