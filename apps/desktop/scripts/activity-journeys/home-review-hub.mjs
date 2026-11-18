import {
  createFixtureActivityScenario,
  navigateFixture,
} from "./journey-helpers.mjs";

export default createFixtureActivityScenario({
  name: "home-review-hub",
  startPath: "/nav",

  async run(journey) {
    await journey.step({
      id: "open-add-account-login",
      label: "Open add-account login",
      intent:
        "Exercise the sign-in route without entering or submitting credentials.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:product-journey",
          domain: "account",
          activity: "signing_in",
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/login?mode=add-account");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL((url) => url.pathname === "/login");
        await page
          .getByRole("heading", { name: "Add Account", exact: true })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:product-journey",
          domain: "account",
          activity: "signing_in",
        });
      },
    });

    await journey.step({
      id: "open-registration-surface",
      label: "Open registration surface",
      intent:
        "Exercise the public registration route without submitting account data.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:product-journey",
          domain: "account",
          activity: "registering",
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/register?mode=add-account");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL((url) => url.pathname === "/register");
        await page.getByRole("heading", { name: /Join LumoraLingo/ }).waitFor();
        await waitForPrimary({
          sourceId: "web:product-journey",
          domain: "account",
          activity: "registering",
        });
      },
    });

    await journey.step({
      id: "open-performance-insights",
      label: "Open learning insights",
      intent: "Verify the deterministic performance route owns its activity.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:performance-insights",
          domain: "insights",
          activity: "inspecting",
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/performance");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL((url) => url.pathname === "/performance");
        const expected = {
          sourceId: "web:performance-insights",
          domain: "insights",
          activity: "inspecting",
        };
        await waitForPrimary(expected);
        await page.waitForTimeout(500);
        await waitForPrimary(expected);
      },
    });

    await journey.step({
      id: "open-settings-surface",
      label: "Open Settings",
      intent:
        "Verify Settings publishes configuration activity without mutation.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:settings",
          domain: "settings",
          activity: "configuring",
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/settings");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL((url) => url.pathname === "/settings");
        const expected = {
          sourceId: "web:settings",
          domain: "settings",
          activity: "configuring",
        };
        await waitForPrimary(expected);
        await page.waitForTimeout(500);
        await waitForPrimary(expected);
      },
    });

    await journey.step({
      id: "open-weak-points",
      label: "Open Weak Points",
      intent: "Verify the bounded Weak Points route owns its activity.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:weak-points",
          domain: "insights",
          activity: "inspecting",
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/weak-points");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL((url) => url.pathname === "/weak-points");
        const expected = {
          sourceId: "web:weak-points",
          domain: "insights",
          activity: "inspecting",
        };
        await waitForPrimary(expected);
        await page.waitForTimeout(500);
        await waitForPrimary(expected);
      },
    });

    await journey.step({
      id: "open-authenticated-home",
      label: "Open authenticated Home",
      intent:
        "Establish deterministic Home activity without exposing credentials.",
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:nav-dashboard",
          domain: "library",
          activity: "browsing",
        },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/nav");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL((url) => url.pathname === "/nav");
        await page
          .getByRole("button", { name: "Review", exact: true })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:nav-dashboard",
          domain: "library",
          activity: "browsing",
        });
      },
    });

    await journey.step({
      id: "open-review-hub",
      label: "Open Review from the top navigation",
      intent:
        "Verify page navigation publishes the Review mode-selection activity.",
      control: { role: "button", name: "Review" },
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("button", { name: "Review", exact: true }).click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL((url) => url.pathname === "/review");
        await page
          .getByRole("tab", {
            name: "Reading",
            exact: true,
            selected: true,
          })
          .waitFor();
        await page.getByText("No matching items", { exact: true }).waitFor();
        await waitForPrimary({
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        });
      },
    });

    await journey.step({
      id: "select-podcast-review",
      label: "Select Podcast Review category",
      intent:
        "Verify Podcast Review mode selection updates ongoing Review context.",
      control: { role: "tab", name: "Podcasts" },
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("tab", { name: "Podcasts", exact: true }).click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL(
          (url) =>
            url.pathname === "/review" &&
            url.searchParams.get("category") === "podcast",
        );
        await page
          .getByRole("tab", { name: "Podcasts", exact: true, selected: true })
          .waitFor();
        await page.getByText("No matching items", { exact: true }).waitFor();
        await waitForPrimary({
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        });
      },
    });

    await journey.step({
      id: "select-reading-review",
      label: "Select Reading Review category",
      intent:
        "Verify Review Hub mode selection updates ongoing activity without creating a confirmed action.",
      control: { role: "tab", name: "Reading" },
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("tab", { name: "Reading", exact: true }).click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL(
          (url) =>
            url.pathname === "/review" &&
            url.searchParams.get("category") === "reading",
        );
        await page
          .getByRole("tab", { name: "Reading", exact: true, selected: true })
          .waitFor();
        await page.getByText("No matching items", { exact: true }).waitFor();
        await waitForPrimary({
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        });
      },
    });
  },
});
