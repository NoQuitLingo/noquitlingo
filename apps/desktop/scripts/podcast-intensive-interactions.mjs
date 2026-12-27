import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Real Electron input and browser geometry; media time is supplied by the full
// player's deterministic Audio fixture. This is not an acoustic latency test.
export async function verifyPodcastIntensiveInteractions({
  page,
  inspector,
  episodeId,
  segments,
  outputDirectory,
}) {
  mkdirSync(outputDirectory, { recursive: true });
  const report = { checks: [], metrics: {} };
  const check = async (name, run) => {
    try {
      await run();
      report.checks.push({ name, passed: true });
    } catch (error) {
      report.checks.push({ name, passed: false, error: error.message });
    }
  };
  const frames = () =>
    page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
  const slider = page.getByRole("slider", { name: "Seek audio" });
  const scroller = page.locator('[data-virtuoso-scroller="true"]');
  const locate = page.getByRole("button", {
    name: "Back to playing sentence",
    exact: true,
  });
  const setPosition = async (index) => {
    const bounds = await slider.boundingBox();
    // Use the real external-seek boundary so the keyboard navigation anchor is
    // reset too, rather than imposing media time behind the player's back.
    await page.mouse.click(
      bounds.x +
        8 +
        (bounds.width - 16) * ((segments[index].start_time + 0.5) / 180),
      bounds.y + bounds.height / 2,
    );
    await slider.evaluate((input) => input.blur());
    await frames();
  };
  const centered = () =>
    page.waitForFunction(
      () => {
        const scroller = document.querySelector(
          '[data-virtuoso-scroller="true"]',
        );
        const row = scroller?.querySelector(
          '[data-audio-segment-active="true"]',
        );
        if (!row) return false;
        const viewport = scroller.getBoundingClientRect();
        const target = row.getBoundingClientRect();
        return (
          Math.abs(
            (target.top + target.bottom - viewport.top - viewport.bottom) / 2,
          ) < 36
        );
      },
      undefined,
      { timeout: 2000 },
    );
  const browse = async () => {
    const bounds = await scroller.boundingBox();
    await page.mouse.move(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    await page.mouse.wheel(0, 450);
    await frames();
  };
  const audioSnapshot = () =>
    page.evaluate((episodeId) => {
      const audio = window.__podcastTestAudios.find((item) =>
        item.src.includes(`/api/podcast/episode/${episodeId}/`),
      );
      return {
        time: audio.currentTime,
        paused: audio.paused,
        seeks: audio.seeks.length,
      };
    }, episodeId);

  await page.bringToFront();
  if (!(await audioSnapshot()).paused) await page.keyboard.press("Space");
  await page.evaluate(() => document.fonts.ready);
  const show = page.getByRole("button", {
    name: "Show transcript",
    exact: true,
  });
  if (await show.isVisible()) await show.click();
  await setPosition(20);
  await locate.click();
  await centered();

  await check("drag fill stays aligned with thumb before release", async () => {
    const bounds = await slider.boundingBox();
    await slider.hover();
    await page.mouse.move(
      bounds.x + bounds.width * (segments[20].start_time / 180),
      bounds.y + bounds.height / 2,
    );
    await page.mouse.down();
    const before = await audioSnapshot();
    const gaps = [];
    for (const fraction of [0.75, 0.3, 0.65]) {
      await page.mouse.move(
        bounds.x + bounds.width * fraction,
        bounds.y + bounds.height / 2,
        { steps: 3 },
      );
      gaps.push(
        await slider.evaluate((input) => {
          // PlaybackSeekTrack nests the thumb inside its clamped fill.
          const fill = input.parentElement.querySelector(
            ':scope > [aria-hidden="true"][dir="ltr"] > div:has(> div)',
          );
          const thumb = fill?.querySelector(":scope > div");
          if (!fill || !thumb) throw new Error("Missing seek fill or thumb");
          const fillBox = fill.getBoundingClientRect();
          const thumbBox = thumb.getBoundingClientRect();
          if (!fillBox.width || !thumbBox.width)
            throw new Error("Empty seek fill or thumb");
          return Math.abs(fillBox.right - (thumbBox.left + thumbBox.right) / 2);
        }),
      );
    }
    await page.screenshot({ path: join(outputDirectory, "drag-preview.png") });
    const during = await audioSnapshot();
    await page.mouse.up();
    await slider.evaluate((input) => input.blur());
    report.metrics.dragGapPixels = gaps;
    assert.equal(during.seeks, before.seeks, "drag preview must not seek");
    assert.equal(
      (await audioSnapshot()).seeks,
      before.seeks + 1,
      "release seeks exactly once",
    );
    assert(
      gaps.every((gap) => gap < 2),
      `fill/thumb gaps: ${gaps.join(", ")} px`,
    );
  });

  for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
    await check(`${key} restores viewport follow after browsing`, async () => {
      await setPosition(20);
      await locate.click();
      await centered();
      await browse();
      await page.keyboard.press(key);
      await centered();
    });
  }

  await check(
    "F locates without seeking, changing visibility, or changing play intent",
    async () => {
      await setPosition(20);
      await locate.click();
      await centered();
      await browse();
      const before = await audioSnapshot();
      await page.keyboard.press("f");
      await centered();
      assert.deepEqual(await audioSnapshot(), before);
      assert.match(await locate.getAttribute("title"), /\bF\b/);
      assert.equal(await locate.getAttribute("aria-keyshortcuts"), "F");
    },
  );

  await check(
    "Inspector captures a reveal of a non-playing sentence and current visibility",
    async () => {
      await setPosition(20);
      await locate.click();
      await page
        .getByRole("button", { name: "Mask transcript", exact: true })
        .click();
      const row = page.locator('[data-audio-segment-index="19"]');
      const before = await audioSnapshot();
      await row.click();
      assert.equal(
        await row.getAttribute("data-audio-segment-visible"),
        "true",
      );
      assert.deepEqual(
        await audioSnapshot(),
        before,
        "reveal must not seek or play",
      );
      let captured = false;
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const state = await inspector.evaluate(() =>
          window.noQuitLingoContextInspector.getState(),
        );
        const media = state.context.ongoing.primary?.state;
        const reveal = state.context.recent.find(
          (item) => item.type === "media.subtitle_revealed.v1",
        );
        captured =
          media?.transcriptVisibility === "mask" &&
          media.activeSegment?.textVisible === false &&
          media.surroundingSegments.some(
            (segment) => segment.index === 19 && segment.textVisible === true,
          ) &&
          reveal?.payload?.segmentIndex === 19;
        if (captured) break;
        await new Promise((done) => setTimeout(done, 50));
      }
      assert(
        captured,
        "Inspector must distinguish a revealed non-playing row from the masked playing row",
      );
      await page.screenshot({
        path: join(outputDirectory, "revealed-transcript.png"),
      });
    },
  );

  await check(
    "lookup preserves detached browsing; the next arrow restores following",
    async () => {
      await setPosition(20);
      await locate.click();
      await centered();
      const bounds = await scroller.boundingBox();
      await page.mouse.move(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2,
      );
      await page.mouse.wheel(0, -100);
      await frames();
      const row = page.locator('[data-audio-segment-index="19"]');
      if ((await row.getAttribute("data-audio-segment-visible")) !== "true")
        await row.click();
      await row.locator("[data-word]").first().click();
      const lookup = page.locator("[data-word-inspector]");
      await lookup.waitFor({ state: "visible" });
      const close = lookup.getByRole("button", {
        name: "Close dictionary",
        exact: true,
      });
      const closeBounds = await close.boundingBox({ timeout: 5000 });
      assert(
        closeBounds && closeBounds.width <= 2 && closeBounds.height <= 2,
        "Desktop lookup keeps Close dictionary accessible without a resting close icon",
      );
      const top = await scroller.evaluate((node) => node.scrollTop);
      await page.keyboard.press("Escape");
      await lookup.waitFor({ state: "hidden" });
      await frames();
      assert(
        Math.abs((await scroller.evaluate((node) => node.scrollTop)) - top) < 2,
        "lookup close must not yank the transcript",
      );
      await page.keyboard.press("ArrowDown");
      await centered();
    },
  );

  await page
    .getByRole("button", { name: "Show transcript", exact: true })
    .click();
  await check(
    "rapid taps retain every seek and publish the final active sentence",
    async () => {
      const rounds = [];
      report.metrics.rapidNavigation = rounds;
      for (let round = 0; round < 3; round += 1) {
        await setPosition(20);
        await locate.click();
        await centered();
        await page.evaluate(() => {
          window.__podcastInputKeys = [];
          window.__podcastInputCommits = [];
          window.__podcastInputObserver?.disconnect();
          window.__podcastInputObserver = new MutationObserver(() => {
            const row = document.querySelector(
              '[data-audio-segment-active="true"]',
            );
            if (row)
              window.__podcastInputCommits.push({
                index: Number(row.dataset.audioSegmentIndex),
                at: performance.now(),
              });
          });
          window.__podcastInputObserver.observe(
            document.querySelector('[data-virtuoso-scroller="true"]'),
            {
              subtree: true,
              attributes: true,
              attributeFilter: ["data-audio-segment-active"],
            },
          );
        });
        const before = await audioSnapshot();
        const expected = [];
        for (let index = 19; index >= 14; index -= 1) {
          await page.keyboard.press("ArrowUp");
          expected.push(segments[index].start_time);
        }
        await page
          .locator(
            '[data-audio-segment-index="14"][data-audio-segment-active="true"]',
          )
          .waitFor();
        await frames();
        const sample = await page.evaluate(
          ({ episodeId, start }) => {
            const audio = window.__podcastTestAudios.find((item) =>
              item.src.includes(`/api/podcast/episode/${episodeId}/`),
            );
            const seeks = audio.seeks.slice(start);
            const keys = window.__podcastInputKeys;
            const commits = window.__podcastInputCommits;
            const animations = [
              ...document.querySelectorAll("[data-audio-segment-index]"),
            ].flatMap((row) => row.getAnimations());
            const navigationMotion = animations.filter((animation) =>
              animation.effect
                .getKeyframes()
                .some(
                  (frame) =>
                    frame.transform !== undefined ||
                    frame.opacity !== undefined,
                ),
            );
            window.__podcastInputObserver.disconnect();
            return {
              seeks,
              keyToSeekMs: seeks.map((seek, index) => seek.at - keys[index].at),
              keyToActiveDomMs: keys.map(
                (key, index) =>
                  (commits.find(
                    (commit) =>
                      commit.index === 19 - index && commit.at >= key.at,
                  )?.at ?? NaN) - key.at,
              ),
              activeTransitionDurationsMs: animations.map(
                (animation) => animation.effect.getTiming().duration,
              ),
              navigationMotionDurationsMs: navigationMotion.map(
                (animation) => animation.effect.getTiming().duration,
              ),
            };
          },
          { episodeId, start: before.seeks },
        );
        assert.deepEqual(
          sample.seeks.map((seek) => seek.time),
          expected,
          "every key press must perform its own ordered seek",
        );
        rounds.push(sample);
        assert.deepEqual(
          sample.navigationMotionDurationsMs,
          [],
          "sentence activation must not queue animated transforms or opacity behind rapid input",
        );
      }
    },
  );
  writeFileSync(
    join(outputDirectory, "report.json"),
    JSON.stringify(report, null, 2),
  );
  const failures = report.checks.filter((check) => !check.passed);
  assert.equal(
    failures.length,
    0,
    failures.map((failure) => `${failure.name}: ${failure.error}`).join("\n"),
  );
  return report;
}
