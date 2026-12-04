import assert from "node:assert/strict";
import {
  assertLoginCredentialsHidden,
  preparePasswordLogin,
} from "../actions/login.mjs";

export default {
  id: "login",
  description: "Sign in and wait for Home",
  requiresCredentials: true,
  async prepare({ page, appOrigin, backendOrigin, credentials, checkpoint }) {
    const submit = await preparePasswordLogin({
      page,
      appOrigin,
      backendOrigin,
      credentials,
    });
    checkpoint("login-form-masked");
    return submit;
  },
  async run({ page, appOrigin, credentials, checkpoint }, submit) {
    const { status, ok } = await submit();
    checkpoint("login-response", { status });
    assert(ok, `Login returned HTTP ${status}`);

    await page.waitForURL(
      (url) => url.origin === appOrigin && url.pathname === "/nav",
    );
    await page
      .getByTestId("nav-dashboard-scroll-root")
      .getByRole("main")
      .waitFor({ state: "visible" });
    await assertLoginCredentialsHidden(page, credentials);
    checkpoint("home-visible", { route: "/nav" });
  },
};
