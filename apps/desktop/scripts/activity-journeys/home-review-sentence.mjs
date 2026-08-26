import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

export default createFixtureActivityScenario({
  name: "home-review-sentence",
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
          .getByRole("link", {
            name: "Continue sentence review",
            exact: true,
          })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        });
      },
    });

    await journey.step({
      id: "select-article-review",
      label: "Select Article Review mode",
      intent:
        "Verify Review Hub mode selection updates ongoing activity without creating a confirmed action.",
      control: { role: "link", href: "/review?tab=reading" },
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
        await page.locator('a[href="/review?tab=reading"]').click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL(
          (url) =>
            url.pathname === "/review" &&
            url.searchParams.get("tab") === "reading",
        );
        await page
          .getByRole("link", { name: "Continue article review", exact: true })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        });
      },
    });

    await journey.step({
      id: "select-podcast-review",
      label: "Select Podcast Review mode",
      intent:
        "Verify Podcast Review mode selection updates ongoing Review context.",
      control: { role: "link", href: "/review?tab=podcast" },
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
        await page.locator('a[href="/review?tab=podcast"]').click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL(
          (url) =>
            url.pathname === "/review" &&
            url.searchParams.get("tab") === "podcast",
        );
        await page
          .getByRole("link", { name: "Continue podcast review", exact: true })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        });
      },
    });

    await journey.step({
      id: "select-sentence-review",
      label: "Return to Sentence Review mode",
      intent:
        "Restore the Sentence Review Hub state before entering the queue.",
      control: { role: "link", href: "/review?tab=sentence" },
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
        await page.locator('a[href="/review?tab=sentence"]').click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.waitForURL(
          (url) =>
            url.pathname === "/review" &&
            url.searchParams.get("tab") === "sentence",
        );
        await page
          .getByRole("link", { name: "Continue sentence review", exact: true })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:review-hub",
          domain: "review",
          activity: "choosing_review",
        });
      },
    });

    await journey.step({
      id: "continue-sentence-review",
      label: "Continue into Sentence Review",
      intent:
        "Verify a functional Review CTA publishes ongoing and confirmed activity.",
      control: { role: "link", name: "Continue sentence review" },
      expect: {
        capture: "required",
        primary: {
          sourceId: "web:sentence-review",
          domain: "review",
          activity: "reviewing",
        },
        factTypes: ["review.session_started.v1"],
        recentItemTypes: ["review.session_started.v1"],
        maxFactTypeCounts: { "review.session_started.v1": 1 },
        excludedCompanionSourceIds: ["web:product-journey"],
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("link", {
            name: "Continue sentence review",
            exact: true,
          })
          .click();
      },
      async waitUntil({ page, waitForPrimary, readActivity }) {
        await page.waitForURL((url) => url.pathname === "/review/sentences");
        await page
          .getByRole("button", { name: "Forgot", exact: true })
          .waitFor();
        await waitForPrimary({
          sourceId: "web:sentence-review",
          domain: "review",
          activity: "reviewing",
        });
        await waitForFact(readActivity, "review.session_started.v1");
      },
    });
  },
});
