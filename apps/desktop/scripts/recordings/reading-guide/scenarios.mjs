import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  atlas,
  bookTitle,
  opening,
  pdf,
  retry,
  second,
  seenKey,
  sparse,
  subtleDefinition,
} from "./fixture.mjs";

const show = (locator) => locator.waitFor({ state: "visible" });
const hide = (locator) => locator.waitFor({ state: "hidden" });
const beat = () => delay(700); // Let a reviewer see intermediate actions in the video.
const box = async (locator) => {
  const bounds = await locator.boundingBox();
  assert(bounds, "Expected visible bounds");
  return bounds;
};
const same = (actual, expected, name) =>
  assert(Math.abs(actual - expected) <= 1, `${name}: ${expected} → ${actual}`);
async function assertToolbarAlignment(ui) {
  const back = await box(ui.button("Back"));
  same(back.height, 28, "Compact toolbar height");
  for (const [name, control] of [
    ["Reading tools", ui.highlights.locator("..")],
    ["TOC", ui.toc],
    ["More", ui.more],
  ]) {
    const bounds = await box(control);
    same(bounds.y, back.y, `${name} top edge vs. Back`);
    same(
      bounds.y + bounds.height,
      back.y + back.height,
      `${name} bottom edge vs. Back`,
    );
  }
  return back.height;
}
async function withinGuideLane(guide, menu) {
  const panel = await box(guide);
  const popover = await box(menu);
  assert(panel.x + panel.width <= popover.x, "More overlaps the guide");
}

export function readerUI(page, appOrigin) {
  const button = (name, scope = page) =>
    scope.getByRole("button", { name, exact: typeof name === "string" });
  const heading = (name) => page.getByRole("heading", { name, exact: true });
  const guide = page.getByRole("region", {
    name: "Reading guide",
    exact: true,
  });
  const more = button("Reader actions");
  const highlights = button("Toggle wordbook highlights");
  const marker = button(/^Marker mode (on|off)$/);
  const wise = button("Show WordWise hints");
  const toc = button(/^TOC\b/);
  const menuGuide = button("Reading guide");
  const study = button("Sentence Study");
  const panel = page.getByRole("complementary", { name: "Table of contents" });
  const sample = button(/^stone bridge(?:: Mark Known)?$/, guide);
  const inspector = page.getByRole("dialog", {
    name: "Lookup stone bridge",
    exact: true,
  });
  const dictionaryClose = button("Close dictionary", inspector);
  const liveLookupWord = page.locator('[data-word="subtle"]:visible').first();
  const liveInspector = page.getByRole("dialog", {
    name: "Lookup subtle",
    exact: true,
  });
  const prompt = (text) =>
    show(guide.getByRole("status").filter({ hasText: text }));
  const content = (chapter) => show(heading(chapter.title));
  const hint = (text = "stone crossing") =>
    guide.getByText(text, { exact: true });
  const scroller = page.locator("[data-reading-scroll-root]");
  const bookCard = (title) =>
    page.getByRole("button", { name: new RegExp(title) });
  const key = (name) => page.keyboard.press(name);
  async function goto(path) {
    await page.goto(new URL(path, appOrigin).href, {
      waitUntil: "domcontentloaded",
    });
  }
  const rawOpen = (chapter) =>
    goto(`/reading?source_id=${encodeURIComponent(chapter.id)}`);
  async function open(chapter = opening, expectGuide = true) {
    // Only reset this fixture profile's presentation flag, not any real data.
    await page.evaluate(
      ({ seenKey, expectGuide }) => {
        if (expectGuide) localStorage.removeItem(seenKey);
        else localStorage.setItem(seenKey, "1");
      },
      { seenKey, expectGuide },
    );
    await rawOpen(chapter);
    await content(chapter);
    if (expectGuide) await prompt("Turn on wordbook highlights.");
  }
  async function openFromBooks(title, chapter) {
    await bookCard(title).click();
    await show(heading(title));
    await beat();
    await button(/^Reading Open the local reading workspace/).click();
    const chapterButton = page
      .getByRole("button")
      .filter({ has: heading(chapter.title) });
    await show(chapterButton);
    await hide(guide);
    await beat();
    await chapterButton.click();
    await content(chapter);
  }
  async function reopen() {
    if ((await more.getAttribute("aria-expanded")) !== "true")
      await more.click();
    await menuGuide.click();
    await prompt("Turn on wordbook highlights.");
    for (const control of [highlights, marker, wise])
      await pressed(control, false);
  }
  async function pressed(locator, expected) {
    assert.equal(await locator.getAttribute("aria-pressed"), String(expected));
  }
  async function focus(locator) {
    assert(
      await locator.evaluate((el) => el === document.activeElement),
      "Expected the action to receive focus",
    );
  }
  async function tabTo(locator, how = "Tab") {
    for (let index = 0; index < 24; index++) {
      if (await locator.evaluate((el) => document.activeElement === el)) return;
      await key(how);
    }
    await focus(locator);
  }
  async function definition() {
    await show(inspector.getByText("A bridge made of stone.", { exact: true }));
    assert.equal(await inspector.getAttribute("aria-modal"), null);
    await hide(
      inspector.getByRole("button", { name: /Mark Known|Add to Review/ }),
    );
  }
  return {
    page,
    button,
    heading,
    key,
    goto,
    rawOpen,
    open,
    content,
    guide,
    more,
    highlights,
    marker,
    wise,
    toc,
    menuGuide,
    study,
    panel,
    sample,
    inspector,
    dictionaryClose,
    liveLookupWord,
    liveInspector,
    prompt,
    hint,
    scroller,
    bookCard,
    openFromBooks,
    reopen,
    pressed,
    focus,
    tabTo,
    definition,
  };
}

const step = (id, title, result, run) => ({ id, title, result, run });
const sampleTwo = "We followed the river home.";

export const scenarios = [
  {
    id: "first-visit",
    title: "Books → first guide → refresh → reopen",
    async prepare({ ui: u }) {
      await u.goto("/library");
      await show(u.bookCard(bookTitle));
    },
    steps: [
      step(
        "from-books",
        "Open the first book from Books",
        "The guide opened automatically after the chapter was ready. Its compact overlay showed the sample and directed focus to Highlights without disabling the other controls.",
        async ({ ui: u }) => {
          await u.openFromBooks(bookTitle, opening);
          await u.prompt("Turn on wordbook highlights.");
          await show(u.sample);
          await u.focus(u.highlights);
          for (const control of [u.highlights, u.marker, u.wise, u.toc, u.more])
            assert(
              await control.isEnabled(),
              "All practice controls should be enabled",
            );
          assert.equal(
            await u.guide.locator("p").count(),
            2,
            "Expected one instruction and one sample paragraph",
          );
          await hide(u.button("Study"));
        },
      ),
      step(
        "seen-on-presentation",
        "Refresh before finishing or dismissing",
        "Simply seeing the guide counted as the first presentation. Reloading the same chapter did not open it again.",
        async ({ ui: u }) => {
          assert.equal(
            await u.page.evaluate((key) => localStorage.getItem(key), seenKey),
            "1",
          );
          await u.page.reload({ waitUntil: "domcontentloaded" });
          await u.content(opening);
          await show(u.more);
          await hide(u.guide);
        },
      ),
      step(
        "reopen-and-skip",
        "Reopen through More and dismiss with ×",
        "The menu reopened the initial sample. Closing with × restored focus to More and did not reserve a row above the real book.",
        async ({ ui: u }) => {
          const realBook = await box(u.scroller);
          await u.reopen();
          const practicing = await box(u.scroller);
          same(practicing.y, realBook.y, "Book top when the guide opens");
          same(
            practicing.height,
            realBook.height,
            "Book height when the guide opens",
          );
          await beat();
          await u.button("Skip", u.guide).click();
          await hide(u.guide);
          await u.focus(u.more);
          assert.equal(
            await u.highlights.getAttribute("aria-disabled"),
            "true",
          );
          assert.match(await u.highlights.getAttribute("title"), /Settings/);
        },
      ),
    ],
  },
  {
    id: "guided-tools",
    title: "Recommended lesson: Highlights, Lookup, Marker, WordWise, Known",
    prepare: ({ ui: u }) => u.open(),
    steps: [
      step(
        "highlights",
        "Show and hide wordbook highlights",
        "Highlights lit the sample word; the second press removed the styling and suggested looking up the phrase.",
        async ({ ui: u }) => {
          const underline = () =>
            u.guide.getByText("lantern", { exact: true }).evaluate((el) => {
              const { borderBottomStyle, borderBottomWidth } =
                getComputedStyle(el);
              return {
                style: borderBottomStyle,
                width: Number.parseFloat(borderBottomWidth),
              };
            });
          assert.equal((await underline()).width, 0);
          await u.highlights.click();
          await u.prompt("Turn off wordbook highlights.");
          await u.pressed(u.highlights, true);
          const lit = await underline();
          assert.equal(lit.style, "dotted");
          assert(lit.width > 0);
          await beat();
          await u.highlights.click();
          await u.prompt("to look it up.");
          await u.pressed(u.highlights, false);
          assert.equal((await underline()).width, 0);
        },
      ),
      step(
        "sample-definition",
        "Look up the sample phrase",
        "The real Inspector showed the sample definition without live vocabulary actions or a modal focus trap.",
        async ({ ui: u }) => {
          await u.sample.click();
          await u.definition();
          await u.focus(u.dictionaryClose);
        },
      ),
      step(
        "mark",
        "Close the definition and try Marker",
        "The close icon advanced to Marker. Clicking the sample in Marker mode displayed ‘stone crossing’ without opening the Inspector.",
        async ({ ui: u }) => {
          await u.dictionaryClose.click();
          await u.prompt("Turn on Marker mode.");
          await u.marker.click();
          await u.prompt("to highlight it and show a hint.");
          await u.pressed(u.marker, true);
          await beat();
          await u.sample.click();
          await show(u.hint());
          await hide(u.inspector);
          await u.prompt("Turn off Marker mode");
        },
      ),
      step(
        "lookup-again",
        "Disable Marker and look up again",
        "The same phrase returned to dictionary behavior. Escape closed only the Inspector and suggested WordWise.",
        async ({ ui: u }) => {
          await u.marker.click();
          await u.pressed(u.marker, false);
          await u.sample.click();
          await u.definition();
          await beat();
          await u.key("Escape");
          await hide(u.inspector);
          await u.prompt("Turn on WordWise to show hints.");
        },
      ),
      step(
        "wordwise",
        "Show both hints, then hide and restore them",
        "WordWise showed the phrase meaning, Highlights added ‘small lamp’, and off/on removed and then restored both meanings.",
        async ({ ui: u }) => {
          await u.wise.click();
          await u.prompt("see a hint for “lantern” too.");
          await show(u.hint());
          await u.highlights.click();
          await show(u.hint("small lamp"));
          await beat();
          await u.wise.click();
          await u.pressed(u.wise, false);
          await hide(u.hint());
          await hide(u.hint("small lamp"));
          await beat();
          await u.wise.click();
          await u.pressed(u.wise, true);
          await show(u.hint());
          await show(u.hint("small lamp"));
          await u.prompt("Double-click");
        },
      ),
      step(
        "mark-known",
        "Double-click to mark the sample known",
        "Double-click removed the phrase hint and highlighted Contents as the next suggestion, without opening the Inspector.",
        async ({ ui: u }) => {
          await u.sample.dblclick();
          await hide(u.hint());
          await show(u.hint("small lamp"));
          await hide(u.inspector);
          await u.prompt("try switching chapters");
          await u.focus(u.toc);
        },
      ),
    ],
  },
  {
    id: "free-order",
    title: "Explore WordWise and Marker before the suggested step",
    prepare: ({ ui: u }) => u.open(),
    steps: [
      step(
        "wordwise-first",
        "Try WordWise as the first action",
        "The phrase hint appeared immediately with Highlights and Marker still off. WordWise could be toggled off and back on.",
        async ({ ui: u }) => {
          await u.wise.click();
          await show(u.hint());
          await u.pressed(u.highlights, false);
          await u.pressed(u.marker, false);
          await beat();
          await u.wise.click();
          await hide(u.hint());
          await u.wise.click();
          await show(u.hint());
        },
      ),
      step(
        "change-tool-during-lookup",
        "Switch tools while the sample Inspector is open",
        "The Inspector did not block the toolbar. Clicking Marker closed the sample lookup, changed the sample mode, and left the guide open.",
        async ({ ui: u }) => {
          await u.sample.click();
          await u.definition();
          await beat();
          await u.marker.click();
          await hide(u.inspector);
          await u.pressed(u.marker, true);
          await u.prompt("to highlight it and show a hint.");
        },
      ),
      step(
        "marker-first",
        "Restart and try Marker first",
        "Starting over cleared sample state. Marker worked before Highlights or any lookup, and turned off without affecting WordWise.",
        async ({ ui: u }) => {
          await u.reopen();
          await u.marker.click();
          await u.sample.click();
          await show(u.hint());
          await u.pressed(u.highlights, false);
          await u.pressed(u.wise, false);
          await beat();
          await u.marker.click();
          await u.pressed(u.marker, false);
          await u.prompt("to look it up.");
        },
      ),
    ],
  },
  {
    id: "sample-chapters",
    title:
      "Contents first, change sample chapters, then navigate the actual book",
    prepare: ({ ui: u }) => u.open(),
    steps: [
      step(
        "contents-first",
        "Open Contents first and close it three ways",
        "The real Contents panel showed exactly the two sample chapters. ×, Escape, and the toolbar toggle closed it without closing the guide.",
        async ({ ui: u }) => {
          await u.toc.click();
          await show(u.panel);
          assert.equal(await u.button(/^Chapter [12]/, u.panel).count(), 2);
          assert.equal(
            await u.button(/^Chapter 1/, u.panel).getAttribute("aria-current"),
            "page",
          );
          await u.focus(u.button("Chapter 2", u.panel));
          await beat();
          await u.button("Close table of contents", u.panel).click();
          await hide(u.panel);
          await u.toc.click();
          await u.key("Escape");
          await hide(u.panel);
          await u.toc.click();
          await u.toc.click();
          await hide(u.panel);
          await u.focus(u.toc);
          await show(u.guide);
        },
      ),
      step(
        "two-way-chapters",
        "Choose the current sample chapter, then switch both ways",
        "Chapter 2 changed only the sample and the current-item marker. The guide stayed in the same lane. Switching back restored the first sample.",
        async ({ ui: u }) => {
          const realUrl = u.page.url();
          const initial = await box(u.guide);
          await u.toc.click();
          await u.button(/^Chapter 1/, u.panel).click();
          await hide(u.panel);
          await show(u.guide.getByText("stone bridge", { exact: true }));
          await u.toc.click();
          await u.button("Chapter 2", u.panel).click();
          await show(u.guide.getByText(sampleTwo, { exact: true }));
          const moved = await box(u.guide);
          same(moved.x, initial.x, "Guide left after Chapter 2");
          same(moved.width, initial.width, "Guide width after Chapter 2");
          assert.equal(u.page.url(), realUrl);
          await u.content(opening);
          await beat();
          await u.toc.click();
          assert.equal(
            await u.button(/^Chapter 2/, u.panel).getAttribute("aria-current"),
            "page",
          );
          await u.button("Chapter 1", u.panel).click();
          await show(u.guide.getByText("stone bridge", { exact: true }));
          await hide(u.guide.getByText(sampleTwo, { exact: true }));
        },
      ),
      step(
        "real-navigation",
        "Return to real Contents and open the real second chapter",
        "More replaced sample Contents instead of stacking panels. After closing the guide, actual Contents listed the book’s chapters and selecting one navigated the real reader without auto-opening the guide.",
        async ({ ui: u }) => {
          await u.toc.click();
          await show(u.panel);
          await u.more.click();
          await show(u.menuGuide);
          await hide(u.panel);
          await u.key("Escape");
          await u.button("Close", u.guide).click();
          await u.toc.click();
          await show(u.button(/^A Map at Low Tide/, u.panel));
          await hide(u.button(/^Chapter 2/, u.panel));
          await beat();
          await u.button(/^The Observatory/, u.panel).click();
          await u.content(second);
          assert.equal(
            new URL(u.page.url()).searchParams.get("source_id"),
            second.id,
          );
          await hide(u.guide);
        },
      ),
    ],
  },
  {
    id: "more-and-study",
    title: "More first, menu dismissal, and the real Sentence Study handoff",
    prepare: ({ ui: u }) => u.open(),
    steps: [
      step(
        "more-first",
        "Open More as the first action",
        "More opened beside the guide; the guide did not move or change width. The menu exposed both Reading guide and Sentence Study.",
        async ({ ui: u }) => {
          const before = await box(u.guide);
          await u.more.click();
          await show(u.study);
          await show(u.menuGuide);
          await withinGuideLane(u.guide, u.study);
          const after = await box(u.guide);
          for (const field of ["x", "y", "width"])
            same(after[field], before[field], `Guide ${field} with More open`);
        },
      ),
      step(
        "dismiss-menu",
        "Close More by toggle, outside click, Escape, and focus leaving",
        "Each method dismissed only More. Escape returned focus to the More button, and the guide remained available.",
        async ({ ui: u }) => {
          await u.more.click();
          await hide(u.menuGuide);
          await u.more.click();
          await u.guide.getByRole("status").click();
          await hide(u.menuGuide);
          await u.more.click();
          await u.key("Escape");
          await hide(u.menuGuide);
          await u.focus(u.more);
          await u.more.click();
          await u.key("Shift+Tab");
          await hide(u.menuGuide);
          await show(u.guide);
        },
      ),
      step(
        "restart-and-study",
        "Restart the guide, then choose real Sentence Study",
        "Choosing Reading guide reset the practice panel. Sentence Study opened the real chapter’s session, and returning to Reading did not restart practice.",
        async ({ ui: u }) => {
          await u.reopen();
          await beat();
          await u.more.click();
          await u.study.click();
          await u.page.waitForURL(
            (url) =>
              url.pathname === "/sentence-study" &&
              url.searchParams.get("source_id") === opening.id,
          );
          await show(u.button("Exit"));
          await hide(u.guide);
          await beat();
          await u.page.goBack();
          await u.content(opening);
          await hide(u.guide);
        },
      ),
    ],
  },
  {
    id: "keyboard",
    title: "Keyboard-only exploration and layered Escape",
    prepare: ({ ui: u }) => u.open(),
    steps: [
      step(
        "tab-and-space",
        "Use Tab and Space instead of the suggested Highlights",
        "Keyboard focus reached WordWise, Space showed the hint, and Enter opened the nonmodal sample definition.",
        async ({ ui: u }) => {
          await u.focus(u.highlights);
          await u.tabTo(u.wise);
          await u.key("Space");
          await show(u.hint());
          await u.tabTo(u.sample);
          await u.key("Enter");
          await u.definition();
          await u.focus(u.dictionaryClose);
        },
      ),
      step(
        "nonmodal",
        "Tab out of the Inspector to the toolbar",
        "Moving focus to Marker did not close the Inspector or trap focus. Enter applied Marker to practice and closed only the lookup.",
        async ({ ui: u }) => {
          await u.tabTo(u.marker);
          await show(u.inspector);
          await u.key("Enter");
          await hide(u.inspector);
          await u.pressed(u.marker, true);
          await show(u.guide);
        },
      ),
      step(
        "escape-order",
        "Close Contents, More, and then the guide with Escape",
        "Escape dismissed each transient panel before the guide. The keyboard reopened the guide through More, and final dismissal returned focus to More.",
        async ({ ui: u }) => {
          await u.tabTo(u.toc);
          await u.key("Enter");
          await show(u.panel);
          await u.key("Escape");
          await hide(u.panel);
          await show(u.guide);
          await u.tabTo(u.more);
          await u.key("Enter");
          await u.key("Tab");
          await u.focus(u.study);
          await u.key("Escape");
          await hide(u.study);
          await show(u.guide);
          await u.focus(u.more);
          await u.key("Escape");
          await hide(u.guide);
          await u.focus(u.more);
          await u.key("Enter");
          await u.tabTo(u.menuGuide);
          await u.key("Enter");
          await u.prompt("Turn on wordbook highlights.");
        },
      ),
      step(
        "keyboard-known-and-chapter",
        "Mark Known and select a chapter with Enter",
        "The keyboard alternative to double-click removed the sample hint. Enter on the focused Chapter 2 changed only the practice sentence.",
        async ({ ui: u }) => {
          await u.tabTo(u.wise);
          await u.key("Space");
          await u.tabTo(u.highlights, "Shift+Tab");
          await u.key("Space");
          await u.focus(u.wise);
          await u.key("Space");
          await u.key("Space");
          await u.prompt("Double-click");
          await u.focus(u.sample);
          await show(u.hint());
          await beat();
          await u.key("Enter");
          await hide(u.hint());
          await hide(u.inspector);
          await u.focus(u.toc);
          await u.key("Enter");
          await show(u.panel);
          await u.focus(u.button("Chapter 2", u.panel));
          await u.key("Enter");
          await show(u.guide.getByText(sampleTwo, { exact: true }));
          await u.content(opening);
        },
      ),
    ],
  },
  {
    id: "preserve-reading",
    title: "Preserve the real chapter, scroll, toolbar, and vocabulary",
    prepare: ({ ui: u }) => u.open(opening, false),
    steps: [
      step(
        "real-state",
        "Check toolbar alignment at a real reading position",
        "Back, reading tools, TOC, and More shared top and bottom edges. The baseline also captured the real chapter URL, scroll offset, pressed states, and settings.",
        async (ctx) => {
          const { ui: u, api } = ctx;
          await u.scroller.hover();
          await u.page.mouse.wheel(0, 540);
          await u.page.waitForFunction(
            () =>
              document.querySelector("[data-reading-scroll-root]")?.scrollTop >
              200,
          );
          await beat();
          // A small upward scroll reveals the real header without returning to the start.
          await u.page.mouse.wheel(0, -110);
          await show(u.more);
          await beat();
          const readState = async () => ({
            url: u.page.url(),
            scroll: await u.scroller.evaluate((el) => el.scrollTop),
            pressed: await Promise.all(
              [u.highlights, u.marker, u.wise].map((locator) =>
                locator.getAttribute("aria-pressed"),
              ),
            ),
            settings: await u.page.evaluate(() =>
              localStorage.getItem("user_settings"),
            ),
          });
          const toolbarHeight = await assertToolbarAlignment(u);
          const baseline = await readState();
          assert(baseline.scroll > 0);
          ctx.readingBaseline = {
            baseline,
            readState,
            requests: api.requests.length,
          };
          return {
            scrollBefore: baseline.scroll,
            pressedBefore: baseline.pressed,
            toolbarHeight,
          };
        },
      ),
      step(
        "no-side-effects",
        "Try every practice control at that reading position",
        "After the practice toggles, sample dictionary and known action, sample chapter switch, and More, the actual chapter URL, scroll and settings were unchanged. No live dictionary, vocabulary, review, or settings requests were made by practice.",
        async ({
          ui: u,
          api,
          readingBaseline: { baseline, readState, requests },
        }) => {
          await u.reopen();
          same(
            await u.scroller.evaluate((el) => el.scrollTop),
            baseline.scroll,
            "Real scroll position when practice opens",
          );
          await u.highlights.click();
          await u.highlights.click();
          await u.wise.click();
          await u.sample.click();
          await u.definition();
          await beat();
          await u.marker.click();
          await assertToolbarAlignment(u);
          await u.sample.click();
          await show(u.hint());
          await u.sample.dblclick();
          await hide(u.hint());
          await u.toc.click();
          await u.button("Chapter 2", u.panel).click();
          await show(u.guide.getByText(sampleTwo, { exact: true }));
          await u.more.click();
          await show(u.study);
          const during = await u.scroller.evaluate((el) => el.scrollTop);
          same(
            during,
            baseline.scroll,
            "Real scroll position while Chapter 2 and More are open in the sample",
          );
          await beat();
          await u.key("Escape");
          await u.button("Close", u.guide).click();
          await hide(u.guide);
          const after = await readState();
          same(
            after.scroll,
            baseline.scroll,
            "Real scroll position after practice",
          );
          assert.deepEqual({ ...after, scroll: baseline.scroll }, baseline);
          const forbidden = api.requests
            .slice(requests)
            .filter(
              ({ method, pathname, search }) =>
                pathname.startsWith("/api/dictionary/sources/lookup/") ||
                (/^(?!GET|HEAD|OPTIONS)/.test(method) &&
                  /^\/api\/(vocabulary|review|settings|learning\/local\/evidence|sentence-study\/context)/.test(
                    pathname,
                  )) ||
                decodeURIComponent(search).includes("reading-guide:"),
            );
          assert.deepEqual(forbidden, []);
          return {
            scrollBefore: baseline.scroll,
            scrollDuring: during,
            scrollAfter: after.scroll,
            pressedAfter: after.pressed,
            forbiddenRequests: forbidden,
          };
        },
      ),
      step(
        "live-lookup",
        "Open a live lookup while the dictionary is unavailable",
        "The real lookup was recorded. A floating notice explained the failed definition read, with a keyboard-accessible retry icon outside the Inspector card. The guide stayed closed.",
        async ({ ui: u, controls }) => {
          controls.failDictionary = true;
          await u.page.mouse.wheel(0, -2000);
          await u.page.waitForFunction(
            () =>
              document.querySelector("[data-reading-scroll-root]")
                ?.scrollTop === 0,
          );
          const [event, dictionary] = await Promise.all([
            u.page.waitForResponse((response) => {
              if (
                new URL(response.url()).pathname !==
                "/api/learning/local/evidence"
              )
                return false;
              const payload = response.request().postDataJSON();
              return (
                payload?.target === opening.id &&
                payload.command?.type === "reading.lookup"
              );
            }),
            u.page.waitForResponse(
              (response) =>
                new URL(response.url()).pathname ===
                "/api/dictionary/sources/lookup/subtle",
            ),
            u.liveLookupWord.click(),
          ]);
          const real = u.liveInspector;
          await show(real);
          assert.equal(
            event.status(),
            200,
            "Expected a fixture acknowledgement for the live lookup",
          );
          assert.equal(dictionary.status(), 503);
          assert.equal(await real.getAttribute("aria-modal"), "true");
          const notice = real
            .getByRole("alert")
            .filter({ hasText: "Couldn't load definitions." });
          await show(notice);
          const retryIcon = u.button("Try again", notice);
          assert.equal((await retryIcon.textContent()).trim(), "");
          const bounds = await box(notice);
          assert(
            bounds.x + bounds.width <= (await box(real)).x,
            "Notice overlaps the Inspector card",
          );
          await show(real.getByPlaceholder("Ask about this word or phrase…"));
          await u.tabTo(retryIcon);
          await hide(u.inspector);
          await hide(u.guide);
        },
      ),
      step(
        "retry-definitions",
        "Retry the dictionary from its notice",
        "Enter on the retry icon dismissed the notice and loaded the definition in the same Inspector, without opening the Reading Guide again.",
        async ({ ui: u, controls }) => {
          controls.failDictionary = false;
          const real = u.liveInspector;
          await u.key("Enter");
          await show(real.getByText(subtleDefinition, { exact: true }));
          await hide(
            real
              .getByRole("alert")
              .filter({ hasText: "Couldn't load definitions." }),
          );
          await hide(u.guide);
        },
      ),
      step(
        "grow-follow-up-draft",
        "Let a longer follow-up use up to three lines",
        "The field grew as the question wrapped, scrolled longer drafts inside the field, and returned to one line after clearing. Revealing Send did not shift the panel content sideways.",
        async ({ ui: u }) => {
          const input = u.liveInspector.getByRole("textbox", {
            name: "Ask a follow-up question",
          });
          const measure = () =>
            input.evaluate((el) => ({
              height: el.clientHeight,
              contentHeight: el.scrollHeight,
              lineHeight: parseFloat(getComputedStyle(el).lineHeight),
            }));
          const empty = await measure();
          const question =
            "Could you explain how this word is used and give a short example?";
          await input.fill(question);
          const wrapped = await measure();
          same(
            wrapped.height,
            empty.height + empty.lineHeight,
            "Two-line draft",
          );
          same(wrapped.contentHeight, wrapped.height, "Wrapped text fits");

          await input.fill(`${question} `.repeat(4).trimEnd());
          const long = await measure();
          same(
            long.height,
            empty.height + 2 * empty.lineHeight,
            "Three-line cap",
          );
          assert(
            long.contentHeight > long.height,
            "Longer text scrolls internally",
          );
          const { x: draftX } = await box(input);
          // Revealing a control near the edge must not scroll the card itself.
          await u
            .button("Send follow-up question", u.liveInspector)
            .evaluate((el) =>
              el.scrollIntoView({ block: "nearest", inline: "center" }),
            );
          same((await box(input)).x, draftX, "Follow-up horizontal position");

          await beat();
          await input.clear();
          same((await measure()).height, empty.height, "Cleared draft height");
        },
      ),
      step(
        "single-review-toggle",
        "Use the single visible vocabulary button",
        "The live header had no visible close icon. Add to Review changed the button in place to Mark Known without closing the lookup.",
        async ({ ui: u }) => {
          const close = u.button("Close dictionary", u.liveInspector);
          const hidden = await box(close);
          assert(
            hidden.width <= 1 && hidden.height <= 1,
            "Close must be hidden when unfocused",
          );
          const add = u.button("Add to Review", u.liveInspector);
          const before = await box(add);
          await add.click();
          const known = u.button("Mark Known", u.liveInspector);
          await show(known);
          const after = await box(known);
          same(after.x, before.x, "Review toggle horizontal position");
          same(after.y, before.y, "Review toggle vertical position");
        },
      ),
      step(
        "dismiss-live-lookup",
        "Dismiss with Escape or a click outside",
        "Both Escape and clicking the book dismissed the live lookup. The close icon appeared on keyboard focus and worked with Enter.",
        async ({ ui: u }) => {
          const { liveInspector, liveLookupWord } = u;
          await u.key("Escape");
          await hide(liveInspector);
          await beat();
          await liveLookupWord.click();
          await show(liveInspector);
          await beat();
          const book = await box(u.heading(opening.title));
          await u.page.mouse.click(book.x + 12, book.y + book.height / 2);
          await hide(liveInspector);
          await beat();
          await liveLookupWord.click();
          await show(liveInspector);
          const close = u.button("Close dictionary", liveInspector);
          await u.tabTo(close);
          assert(
            (await box(close)).width > 1,
            "Close must be visible when focused",
          );
          assert.equal(
            (await close.textContent()).trim(),
            "",
            "The focused close action must not render a text label",
          );
          assert(
            await close.locator("svg").isVisible(),
            "The focused close action must show an icon",
          );
          await beat();
          await u.key("Enter");
          await hide(liveInspector);
          await hide(u.guide);
        },
      ),
    ],
  },
  {
    id: "compact-dark",
    title: "Compact native window, dark theme, guide and panels",
    dark: true,
    prepare: ({ ui: u }) => u.open(),
    steps: [
      step(
        "compact-layout",
        "Verify dark mode at the native minimum window size",
        "The guide and sample fit the dark viewport, and the aligned toolbar controls remained reachable.",
        async ({ ui: u }) => {
          const viewport = await u.page.evaluate(() => ({
            width: innerWidth,
            height: innerHeight,
            theme: document.documentElement.getAttribute("data-theme"),
          }));
          assert.equal(viewport.theme, "dark");
          const toolbarHeight = await assertToolbarAlignment(u);
          for (const control of [
            u.guide,
            u.highlights,
            u.marker,
            u.wise,
            u.toc,
            u.more,
          ]) {
            const rect = await box(control);
            assert(
              rect.x >= -1 && rect.x + rect.width <= viewport.width + 1,
              "Practice control clipped horizontally",
            );
          }
          await u.sample.click();
          await u.definition();
          await beat();
          await u.wise.click();
          await hide(u.inspector);
          await show(u.hint());
          return { ...viewport, toolbarHeight };
        },
      ),
      step(
        "compact-menu",
        "Keep Chapter 2 and More beside the compact guide",
        "The Chapter 2 sample stayed visible while More opened. The menu occupied a separate lane without moving the card.",
        async ({ ui: u }) => {
          await u.toc.click();
          await u.button("Chapter 2", u.panel).click();
          await show(u.guide.getByText(sampleTwo, { exact: true }));
          const before = await box(u.guide);
          await u.more.click();
          await show(u.study);
          await withinGuideLane(u.guide, u.study);
          const after = await box(u.guide);
          for (const field of ["x", "y", "width", "height"])
            same(
              after[field],
              before[field],
              `Dark guide ${field} with More open`,
            );
        },
      ),
    ],
  },
  {
    id: "limited-epub",
    title: "Eligible EPUB with no Contents or Sentence Study",
    prepare: ({ ui: u }) => u.open(sparse),
    steps: [
      step(
        "skip-unavailable-tools",
        "Practice in a book without Contents or Study",
        "The guide skipped the unavailable Contents lesson. More offered Reading guide without an unusable Sentence Study button.",
        async ({ ui: u }) => {
          await hide(u.toc);
          await u.wise.click();
          await u.highlights.click();
          await u.wise.click();
          await u.wise.click();
          await u.prompt("Double-click");
          await u.sample.dblclick();
          await u.prompt("Open More to see the reader menu.");
          await u.more.click();
          await show(u.menuGuide);
          await hide(u.study);
        },
      ),
    ],
  },
  {
    id: "page-reader-boundaries",
    title: "Image-only EPUB and PDF boundaries",
    async prepare({ ui: u }) {
      await u.goto("/library");
      await show(u.bookCard(atlas.title));
    },
    steps: [
      step(
        "image-only-epub",
        "Open an image-only EPUB from Books",
        "The image reader showed a plain chapter title without duplicate badges or a source filename. It had no prose tools and did not consume the guide’s first presentation.",
        async ({ ui: u }) => {
          await u.page.evaluate((key) => localStorage.removeItem(key), seenKey);
          await u.openFromBooks(atlas.title, atlas);
          await hide(u.page.getByText("Image pages", { exact: true }));
          await hide(u.page.getByText("guide atlas", { exact: true }));
          const image = u.page.getByRole("img", {
            name: "Harbor atlas page",
            exact: true,
          });
          await show(image);
          await image.evaluate((element) => element.decode());
          await hide(u.highlights);
          await hide(u.more);
          await hide(u.guide);
          assert.equal(
            await u.page.evaluate((key) => localStorage.getItem(key), seenKey),
            null,
          );
        },
      ),
      step(
        "pdf",
        "Open a PDF in its own reader",
        "The PDF loaded with its text layer and without the EPUB Reading Guide or More menu. It did not consume the guide’s first presentation.",
        async ({ ui: u }) => {
          await u.goto(`/pdf/${pdf.id}`);
          await show(u.heading(pdf.title));
          await show(
            u.page.locator(".noquitlingo-pdf-text-layer span").first(),
          );
          await hide(u.guide);
          await hide(u.more);
          assert.equal(
            await u.page.evaluate((key) => localStorage.getItem(key), seenKey),
            null,
          );
        },
      ),
    ],
  },
  {
    id: "load-and-retry",
    title: "Unavailable chapter → retry → first presentation",
    steps: [
      step(
        "cold-loading",
        "Keep the guide out of the loading state",
        "While the fixture held the chapter request, Reading displayed its opening state and had not consumed the guide’s first presentation.",
        async ({ ui: u, controls }) => {
          await u.page.evaluate((key) => localStorage.removeItem(key), seenKey);
          controls.failLoad = true;
          controls.readGate = Promise.withResolvers();
          await u.rawOpen(retry);
          await show(u.page.getByRole("status", { name: /Opening/i }));
          await hide(u.guide);
          assert.equal(
            await u.page.evaluate((key) => localStorage.getItem(key), seenKey),
            null,
          );
        },
      ),
      step(
        "unavailable",
        "Handle the controlled chapter failure",
        "The load failure showed one retry icon beside the message and no practice panel.",
        async ({ ui: u, controls }) => {
          controls.readGate.resolve();
          const error = u.page.getByRole("alert").filter({
            has: u.heading("Book unavailable"),
          });
          const message = error.getByText("We couldn't load this book.", {
            exact: true,
          });
          const retryIcon = u.button("Try loading book again", error);
          await show(retryIcon);
          const text = await box(message);
          const icon = await box(retryIcon);
          assert(
            icon.x >= text.x + text.width,
            "Retry sits next to the message",
          );
          same(
            icon.y + icon.height / 2,
            text.y + text.height / 2,
            "Retry alignment with the message",
          );
          await hide(u.guide);
        },
      ),
      step(
        "retry",
        "Retry the chapter and wait for the guide",
        "Enter on the retry icon loaded the recovered chapter. The guide then appeared automatically and targeted Highlights.",
        async ({ ui: u, controls }) => {
          controls.failLoad = false;
          await u.tabTo(u.button("Try loading book again"));
          await u.key("Enter");
          await u.content(retry);
          await u.prompt("Turn on wordbook highlights.");
          await u.focus(u.highlights);
        },
      ),
    ],
  },
  {
    id: "ordinary-web",
    title: "Ordinary Web keeps the direct Study button",
    browser: true,
    steps: [
      step(
        "web-study",
        "Open the same chapter in Chromium without the Desktop bridge",
        "Ordinary Web showed Study directly. No Desktop menu or guide was rendered; clicking Study kept the correct source.",
        async ({ ui: u }) => {
          await u.rawOpen(opening);
          await u.content(opening);
          await show(u.button("Study"));
          assert.equal(
            await u.page.evaluate(() => typeof window.noQuitLingoDesktop),
            "undefined",
          );
          await hide(u.guide);
          await hide(u.more);
          await beat();
          await u.button("Study").click();
          await u.page.waitForURL(
            (url) =>
              url.pathname === "/sentence-study" &&
              url.searchParams.get("source_id") === opening.id,
          );
          await show(u.button("Exit"));
        },
      ),
    ],
  },
];
