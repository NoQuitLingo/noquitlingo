import assert from "node:assert/strict";

export async function assertLoginCredentialsHidden(page, { email, password }) {
  const hidden = await page.evaluate(
    ({ email, password }) => {
      const text = document.body.innerText;
      return (
        !text.toLowerCase().includes(email.toLowerCase()) &&
        !text.includes(password)
      );
    },
    { email, password },
  );
  assert(hidden, "The renderer shows an unmasked credential");
}

export async function preparePasswordLogin({
  page,
  appOrigin,
  backendOrigin,
  credentials,
}) {
  const loginUrl = new URL("/login", appOrigin);
  await page.goto(loginUrl.href, { waitUntil: "domcontentloaded" });
  const assertLoginPage = () => {
    const current = new URL(page.url());
    assert(
      current.origin === loginUrl.origin &&
        current.pathname === loginUrl.pathname,
      "The sign-in form left the expected renderer URL",
    );
  };
  assertLoginPage();
  await page
    .getByRole("button", { name: /^(Sign in with email|使用邮箱登录)$/i })
    .click();

  const emailField = page
    .locator('input[type="email"]')
    .filter({ visible: true })
    .first();
  const passwordField = page
    .locator('input[type="password"]')
    .filter({ visible: true })
    .first();
  const signIn = page
    .getByRole("button", { name: /^(Sign in|Log in|登录)$/i })
    .filter({ visible: true })
    .first();
  const styled = await signIn.evaluate((button) => {
    const size = button.getBoundingClientRect();
    return (
      getComputedStyle(button).display === "flex" &&
      size.width > 200 &&
      size.height >= 44
    );
  });
  assert(styled, "The login form is missing its layout styles");

  await page.addStyleTag({
    content: `
      input[type="email"], input[type="password"] { -webkit-text-security: disc !important; }
      [data-noquitlingo-account-details="true"] > span { filter: blur(8px); }
    `,
  });
  assertLoginPage();
  assert.equal(
    await emailField.evaluate(
      (input) => getComputedStyle(input).webkitTextSecurity,
    ),
    "disc",
  );
  assert.equal(await passwordField.getAttribute("type"), "password");
  await emailField.fill(credentials.email);
  await passwordField.fill(credentials.password);
  await assertLoginCredentialsHidden(page, credentials);

  return async function submitPasswordLogin() {
    assertLoginPage();
    const [response] = await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.origin === backendOrigin &&
          url.pathname === "/api/auth/login" &&
          response.request().method() === "POST"
        );
      }),
      signIn.click(),
    ]);
    return { status: response.status(), ok: response.ok() };
  };
}
