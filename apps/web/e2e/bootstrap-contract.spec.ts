import { expect, test } from "@playwright/test";

import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

test("authenticated app bootstrap API contract stays covered", async ({ page }) => {
  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "bootstrap contract", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillNavBootstrapRoute(route, url)) return true;
    return false;
  });

  await page.goto("/nav");

  await expect(page.getByText("Pick up where you left off.")).toBeVisible();
});
