import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { assertLoginCredentialsHidden } from "../actions/login.mjs";
import { openDesktopSection } from "../actions/navigation.mjs";
import login from "./login.mjs";

export default {
  id: "login-to-podcasts",
  description: "Sign in, wait for Home, and open Podcasts",
  requiresCredentials: login.requiresCredentials,
  prepare: login.prepare,
  async run(context, submit) {
    const { page, credentials, checkpoint } = context;
    await login.run(context, submit);

    const library = page.getByTestId("podcast-layout-main");
    await delay(2050);
    await openDesktopSection(page, {
      name: /^(Podcasts?|播客)$/i,
      pathname: "/podcast",
      ready: library.locator(".navigation-content-entrance").first(),
    });
    assert.equal(
      await library.getByRole("alert").filter({ visible: true }).count(),
      0,
      "Podcasts opened with a visible library error",
    );
    await assertLoginCredentialsHidden(page, credentials);
    checkpoint("podcasts-visible", { route: "/podcast" });
  },
};
