import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { assertLoginCredentialsHidden } from "../actions/login.mjs";
import login from "./login.mjs";

export default {
  id: "login-to-podcasts",
  description: "Sign in, wait for Home, and open Podcasts",
  requiresCredentials: login.requiresCredentials,
  prepare: login.prepare,
  async run(context, submit) {
    const { page, appOrigin, credentials, checkpoint } = context;
    await login.run(context, submit);

    const nav = page.locator("[data-lumoralingo-app-top-nav]");
    const name = /^(Podcasts?|播客)$/i;
    const podcasts = nav
      .getByRole("link", { name })
      .or(nav.getByRole("button", { name }))
      .filter({ visible: true })
      .first();
    await podcasts.waitFor({ state: "visible" });
    await delay(2050);
    await podcasts.click();

    await page.waitForURL(
      (url) => url.origin === appOrigin && url.pathname === "/podcast",
    );
    const library = page.getByTestId("podcast-layout-main");
    await library
      .locator(".navigation-content-entrance")
      .first()
      .waitFor({ state: "visible" });
    assert.equal(
      await library.getByRole("alert").filter({ visible: true }).count(),
      0,
      "Podcasts opened with a visible library error",
    );
    await assertLoginCredentialsHidden(page, credentials);
    checkpoint("podcasts-visible", { route: "/podcast" });
  },
};
