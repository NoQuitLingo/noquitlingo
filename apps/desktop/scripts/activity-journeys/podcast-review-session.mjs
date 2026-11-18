import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

let podcastCommands = [];
let blockedExternal = [];

const reviewPrimary = {
  sourceId: "web:podcast-review",
  domain: "review",
  activity: "reviewing_podcast",
};

export default createFixtureActivityScenario({
  name: "podcast-review-session",
  strictFixtures: true,
  async bootstrap({ page }) {
    podcastCommands = [];
    blockedExternal = [];
    page.on("response", (response) => {
      if (response.status() >= 400 && response.url().includes("/api/"))
        console.log(
          "Fixture response failure",
          response.status(),
          new URL(response.url()).pathname,
        );
    });
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (
        ["http:", "https:"].includes(url.protocol) &&
        url.origin !== new URL(page.url()).origin &&
        !(
          url.origin === "http://127.0.0.1:8000" &&
          url.pathname.startsWith("/api/")
        )
      ) {
        blockedExternal.push(
          `${request.method()} ${url.origin}${url.pathname}`,
        );
        return route.abort("blockedbyclient");
      }
      if (url.pathname === "/api/review/stats" && request.method() === "GET")
        return route.fulfill({ json: {} });
      if (
        url.pathname === "/api/learning/local/evidence" &&
        request.method() === "POST"
      ) {
        const body = request.postDataJSON();
        if (body.domain === "podcast") {
          podcastCommands.push(body.command.type);
          console.log("Podcast evidence", body.command.type);
        }
      }
      return route.fallback();
    });
  },
  async run(journey) {
    await journey.step({
      id: "open-podcast-review-hub",
      label: "Open Podcast Review mode",
      intent:
        "Inspect the Podcast category before opening the separate whole-episode review fixture.",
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
        await navigateFixture(page, "/review?category=podcast");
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
      id: "start-podcast-review",
      label: "Start Podcast Review session",
      intent:
        "Publish session start after the fixture content-review authority creates the session.",
      expect: {
        capture: "required",
        primary: reviewPrimary,
        factTypes: ["review.session_started.v1"],
        recentItemTypes: ["review.session_started.v1"],
        maxFactTypeCounts: { "review.session_started.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        // The browse hub lists Clips; whole-episode review keeps its own route.
        await navigateFixture(page, "/review/podcast/7301");
      },
      async waitUntil({ page, waitForPrimary, readActivity }) {
        await page.waitForURL((url) => url.pathname === "/review/podcast/7301");
        await page
          .getByRole("button", { name: "Still Unclear", exact: true })
          .waitFor();
        await waitForPrimary(reviewPrimary);
        await waitForFact(readActivity, "review.session_started.v1");
      },
    });

    await journey.step({
      id: "exit-unfinished-podcast-review",
      label: "Exit unfinished Podcast Review",
      intent: "Leave through Back without completing the admitted session.",
      control: { role: "button", name: "Back" },
      strict: true,
      expect: {
        capture: "required",
        factTypes: ["review.session_exited.v1"],
        recentItemTypes: ["review.session_exited.v1"],
        maxFactTypeCounts: { "review.session_exited.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page.getByRole("button", { name: "Back", exact: true }).click();
      },
      async waitUntil({ page, readActivity }) {
        await page.waitForURL(
          (url) =>
            url.pathname === "/review" &&
            url.searchParams.get("tab") === "podcast",
        );
        await waitForFact(readActivity, "review.session_exited.v1");
        await new Promise((resolve) => setTimeout(resolve, 500));
        const state = await readActivity();
        const exits = state.recentFacts.filter(
          (fact) =>
            fact.type === "review.session_exited.v1" &&
            fact.sourceId === "web:podcast-review" &&
            fact.payload?.reviewMode === "podcast",
        );
        if (exits.length !== 1 || exits[0].payload?.reason !== "route_exit")
          throw new Error(
            `Expected one Podcast route exit; got ${exits.length}`,
          );
        if (
          state.recentFacts.some(
            (fact) => fact.type === "review.session_completed.v1",
          ) ||
          podcastCommands.includes("podcast.complete")
        )
          throw new Error("Unfinished exit completed the session");
      },
    });
    await journey.step({
      id: "reopen-podcast-review",
      label: "Reopen Podcast Review",
      intent:
        "Resume the unfinished episode before completing its two signals.",
      strict: true,
      expect: {
        capture: "required",
        primary: reviewPrimary,
        coverageGapActive: false,
      },
      async action({ page }) {
        await navigateFixture(page, "/review/podcast/7301");
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("button", { name: "Still Unclear", exact: true })
          .waitFor();
        await waitForPrimary(reviewPrimary);
      },
    });

    await journey.step({
      id: "reveal-podcast-review-context",
      label: "Reveal the review sentence",
      intent: "Record the first hidden-to-visible transcript transition.",
      expect: {
        capture: "required",
        primary: reviewPrimary,
        factTypes: ["review.context_revealed.v1"],
        recentItemTypes: ["review.context_revealed.v1"],
        maxFactTypeCounts: { "review.context_revealed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", {
            name: /Context audio opens with a useful sentence\./,
          })
          .click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "review.context_revealed.v1");
      },
    });

    await journey.step({
      id: "mark-podcast-still-unclear",
      label: "Mark the segment still unclear",
      intent:
        "Record the response and replay only after the player accepts the applied seek.",
      control: { role: "button", name: "Still Unclear" },
      expect: {
        capture: "required",
        primary: reviewPrimary,
        factTypes: ["review.response_recorded.v1", "media.segment_replayed.v1"],
        recentItemTypes: [
          "review.response_recorded.v1",
          "media.segment_replayed.v1",
        ],
        maxFactTypeCounts: {
          "review.response_recorded.v1": 1,
          "media.segment_replayed.v1": 1,
        },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Still Unclear", exact: true })
          .click();
      },
      async waitUntil({ readActivity }) {
        await waitForFact(readActivity, "media.segment_replayed.v1");
      },
    });

    for (const [stepId, expectedProgress] of [
      ["advance-first-podcast-signal", "2 / 2"],
      ["advance-final-podcast-signal", null],
    ]) {
      await journey.step({
        id: stepId,
        label:
          expectedProgress === null
            ? "Finish the final Podcast signal"
            : "Advance to the next Podcast signal",
        intent: "Record the accepted response and resulting queue movement.",
        control: { role: "button", name: "Got it, next" },
        expect: {
          capture: "required",
          primary: reviewPrimary,
          factTypes: ["review.response_recorded.v1", "review.item_advanced.v1"],
          recentItemTypes: [
            "review.response_recorded.v1",
            "review.item_advanced.v1",
          ],
          maxFactTypeCounts: {
            "review.response_recorded.v1": 1,
            "review.item_advanced.v1": 1,
          },
          coverageGapActive: false,
        },
        async action({ page }) {
          await page
            .getByRole("button", { name: "Got it, next", exact: true })
            .click();
        },
        async waitUntil({ page, readActivity }) {
          await waitForFact(readActivity, "review.item_advanced.v1");
          if (expectedProgress) {
            await page.getByText(expectedProgress, { exact: true }).waitFor();
          } else {
            await page
              .getByRole("button", { name: "Complete Review", exact: true })
              .waitFor();
          }
        },
      });
    }

    await journey.step({
      id: "complete-podcast-review",
      label: "Complete Podcast Review",
      intent:
        "Publish terminal completion only after the fixture content-review authority accepts it.",
      control: { role: "button", name: "Complete Review" },
      expect: {
        capture: "required",
        factTypes: ["review.session_completed.v1"],
        recentItemTypes: ["review.session_completed.v1"],
        maxFactTypeCounts: { "review.session_completed.v1": 1 },
        coverageGapActive: false,
      },
      async action({ page }) {
        await page
          .getByRole("button", { name: "Complete Review", exact: true })
          .click();
      },
      async waitUntil({ page, readActivity }) {
        await waitForFact(readActivity, "review.session_completed.v1");
        await page.waitForURL(
          (url) =>
            url.pathname === "/review" &&
            url.searchParams.get("tab") === "podcast",
        );
        for (
          let i = 0;
          i < 100 && !podcastCommands.includes("podcast.complete");
          i++
        )
          await new Promise((resolve) => setTimeout(resolve, 100));
        if (!podcastCommands.includes("podcast.complete"))
          throw new Error("Podcast completion evidence was not sent");
        console.log(
          "Blocked external requests:",
          JSON.stringify(blockedExternal),
        );
      },
    });
  },
});
