import assert from "node:assert/strict";
import { join } from "node:path";
import { currentActivityFixture } from "./current-activity-fixtures.mjs";
import {
  createFixtureActivityScenario,
  navigateFixture,
  waitForFact,
} from "./journey-helpers.mjs";

const readingPrimary = {
  sourceId: "web:reading-mode",
  domain: "reading",
  activity: "reading",
};

function backgroundColor(element) {
  // Finish the old 150ms background transition too, so a first-frame sample
  // cannot falsely pass if hover feedback is reintroduced.
  for (const animation of element.getAnimations()) animation.finish();
  return getComputedStyle(element).backgroundColor;
}

export default createFixtureActivityScenario({
  name: "reading-lookup-feedback",
  strictFixtures: true,
  launchEnv: {
    NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
    NOQUITLINGO_DESKTOP_AUTO_LAUNCH: undefined,
    ELECTRON_RUN_AS_NODE: undefined,
  },
  async run(journey) {
    await journey.step({
      id: "open-reading",
      intent:
        "Load the real Reading renderer with a word and a visible core-level collocation.",
      strict: true,
      expect: { capture: "required", primary: readingPrimary },
      async action({ page }) {
        await navigateFixture(
          page,
          `/reading?source_id=${encodeURIComponent(currentActivityFixture.reading.sourceId)}`,
        );
      },
      async waitUntil({ page, waitForPrimary }) {
        await page
          .getByRole("heading", { name: currentActivityFixture.reading.title })
          .waitFor();
        await page.locator('[data-word="subtle"]').first().waitFor();
        await page
          .locator(
            `[data-word="${currentActivityFixture.reading.collocation.text}"][data-collocation="true"]`,
          )
          .first()
          .waitFor();
        await waitForPrimary(readingPrimary);
      },
    });

    for (const [id, term] of [
      ["word", "subtle"],
      ["collocation", currentActivityFixture.reading.collocation.text],
    ]) {
      await journey.step({
        id: `${id}-without-background-feedback`,
        intent:
          "Keep the background unchanged on hover and pointer-down, then open the actual lookup dialog.",
        strict: true,
        expect: {
          capture: "required",
          primary: readingPrimary,
          factTypes: ["reading.lookup_opened.v1"],
        },
        async action({ page }) {
          const token = page.locator(`[data-word="${term}"]`).first();
          await page.mouse.move(0, 0);
          const before = await token.evaluate(backgroundColor);
          await page.screenshot({
            path: join(journey.artifactDir, `${id}-before.png`),
          });
          await token.hover();
          const hover = await token.evaluate(backgroundColor);
          assert.equal(hover, before, `${term}: hover changed the background`);
          let pressed;
          await page.mouse.down();
          try {
            pressed = await token.evaluate(backgroundColor);
            assert.equal(
              pressed,
              before,
              `${term}: pointer-down changed the background`,
            );
            await page.screenshot({
              path: join(journey.artifactDir, `${id}-pressed.png`),
            });
          } finally {
            await page.mouse.up();
          }
          process.stdout.write(
            `${JSON.stringify({ term, before, hover, pressed })}\n`,
          );
        },
        async waitUntil({ page, readActivity }) {
          await page
            .getByRole("dialog", { name: `Lookup ${term}`, exact: true })
            .waitFor();
          await page
            .getByText("A short, deterministic explanation.", { exact: true })
            .waitFor();
          await waitForFact(readActivity, "reading.lookup_opened.v1");
        },
      });
      await journey.page
        .getByRole("button", { name: "Close dictionary", exact: true })
        .click();
      await journey.page.getByRole("dialog").waitFor({ state: "hidden" });
    }
  },
});
