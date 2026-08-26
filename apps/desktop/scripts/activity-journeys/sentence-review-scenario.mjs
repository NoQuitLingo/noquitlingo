import { currentActivityFixture } from "./current-activity-fixtures.mjs";
import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const primary = {
  sourceId: "web:sentence-review",
  domain: "review",
  activity: "reviewing",
};

export function createSentenceReviewRatingScenario(action) {
  const label = action[0].toUpperCase() + action.slice(1);
  return createFixtureActivityScenario({
    name: `sentence-review-${action}`,
    async run(journey) {
      await journey.step({
        id: "open-sentence-review",
        label: "Open deterministic Sentence Review",
        intent:
          "Start one isolated Sentence Review session from fixture-backed queue data.",
        expect: {
          capture: "required",
          primary,
          factTypes: ["review.session_started.v1"],
          recentItemTypes: ["review.session_started.v1"],
          maxFactTypeCounts: { "review.session_started.v1": 1 },
          excludedCompanionSourceIds: ["web:product-journey"],
          coverageGapActive: false,
        },
        async action({ page }) {
          await navigateFixture(page, "/review/sentences");
        },
        async waitUntil({ page, waitForPrimary, readActivity }) {
          await page.waitForURL((url) => url.pathname === "/review/sentences");
          await page
            .getByRole("button", { name: label, exact: true })
            .waitFor();
          await waitForPrimary(primary);
          await waitForFact(readActivity, "review.session_started.v1");
        },
      });

      await journey.step({
        id: `record-${action}`,
        label: `Record ${label} response`,
        intent:
          "Publish the response only after the fixture authority accepts the schedule transition.",
        control: { role: "button", name: label },
        expect: {
          capture: "required",
          primary,
          factTypes:
            action === "forgot"
              ? ["review.response_recorded.v1", "review.help_requested.v1"]
              : ["review.response_recorded.v1"],
          recentItemTypes: ["review.response_recorded.v1"],
          maxFactTypeCounts: { "review.response_recorded.v1": 1 },
          coverageGapActive: false,
        },
        async action({ page }) {
          await page.getByRole("button", { name: label, exact: true }).click();
        },
        async waitUntil({ page, readActivity }) {
          await waitForFact(readActivity, "review.response_recorded.v1");
          if (action === "forgot") {
            await page
              .getByText("A short, deterministic explanation.")
              .waitFor();
            await waitForFact(readActivity, "review.help_requested.v1");
          } else {
            await page
              .getByRole("button", { name: "Next", exact: true })
              .waitFor();
          }
        },
        assess({ analysis }) {
          const response = analysis.observedFacts.find(
            (fact) => fact.type === "review.response_recorded.v1",
          );
          return response?.payload?.action === action
            ? []
            : [
                {
                  code: "review_action_mismatch",
                  detail:
                    "Accepted Review Fact did not retain the selected rating.",
                  actual: response?.payload?.action ?? null,
                  expected: action,
                },
              ];
        },
      });

      if (action === "forgot") {
        await journey.step({
          id: "continue-assistance",
          label: "Continue assistance and advance",
          intent:
            "Keep the initial unclear semantics while recording an assisted response and confirmed queue movement.",
          control: { role: "button", name: "Still Unclear" },
          expect: {
            capture: "required",
            primary,
            factTypes: ["review.help_response.v1"],
            recentItemTypes: ["review.help_response.v1"],
            coverageGapActive: false,
          },
          async action({ page }) {
            await page
              .getByRole("button", { name: "Still Unclear", exact: true })
              .click();
          },
          async waitUntil({ page, readActivity }) {
            await waitForFact(readActivity, "review.help_response.v1");
            await page.getByText("Stage 2/4", { exact: true }).waitFor();
          },
        });

        await journey.step({
          id: "accept-assistance",
          label: "Accept assistance",
          intent:
            "Record Got it and advance to the next card after the assisted transition.",
          control: { role: "button", name: "Got it" },
          expect: {
            capture: "required",
            primary,
            factTypes: ["review.help_response.v1", "review.item_advanced.v1"],
            recentItemTypes: [
              "review.help_response.v1",
              "review.item_advanced.v1",
            ],
            coverageGapActive: false,
          },
          async action({ page }) {
            await page
              .getByRole("button", { name: "Got it", exact: true })
              .click();
          },
          async waitUntil({ page, readActivity }) {
            await waitForFact(readActivity, "review.item_advanced.v1");
            await page
              .getByText(currentActivityFixture.reading.sentences[1])
              .waitFor();
          },
        });
      } else {
        await journey.step({
          id: "advance-after-response",
          label: "Advance after accepted response",
          intent:
            "Move the queue only after the accepted response remains visible.",
          control: { role: "button", name: "Next" },
          expect: {
            capture: "required",
            primary,
            factTypes: ["review.item_advanced.v1"],
            recentItemTypes: ["review.item_advanced.v1"],
            coverageGapActive: false,
          },
          async action({ page }) {
            await page
              .getByRole("button", { name: "Next", exact: true })
              .click();
          },
          async waitUntil({ page, readActivity }) {
            await waitForFact(readActivity, "review.item_advanced.v1");
            await page
              .getByText(currentActivityFixture.reading.sentences[1])
              .waitFor();
          },
        });
      }
    },
  });
}
