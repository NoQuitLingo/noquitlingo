import { expect, test } from "@playwright/test";

const backendOrigin = process.env.NOQUITLINGO_EPUB_CSS_E2E_BACKEND_URL;
const email = process.env.NOQUITLINGO_EPUB_CSS_E2E_EMAIL ?? "admin@test.com";
const password =
  process.env.NOQUITLINGO_EPUB_CSS_E2E_PASSWORD ?? "111admin@test.com";

const fixtureTitle = "Mobile E2E Reading Fixture";
const hiddenMarkers = [
  "CSS HIDDEN LEAK MARKER",
  "CSS INVISIBLE LEAK MARKER",
] as const;

type RuntimeSemantic = {
  bottom: number;
  fontSize: number;
  fontStyle: string;
  fontWeight: number;
  tag: string;
  text: string;
  textDecorationLine: string;
  top: number;
};

test("renders seeded EPUB CSS semantics through the real Web stack", async ({
  page,
}, testInfo) => {
  test.skip(
    !backendOrigin,
    "Set NOQUITLINGO_EPUB_CSS_E2E_BACKEND_URL to an isolated seeded backend.",
  );

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  const failedResponses: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("requestfailed", (request) => {
    failedRequests.push(
      `${request.method()} ${request.url()}: ${request.failure()?.errorText ?? "failed"}`,
    );
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      failedResponses.push(`${response.status()} ${response.url()}`);
    }
  });

  await page.goto("/login");
  await page.getByRole("button", { name: /Accounts & servers/i }).click();
  await page.getByRole("radio", { name: "Self-hosted server" }).click();
  await page.getByLabel("Server address").fill(backendOrigin!);
  await page.getByRole("button", { name: "Save server" }).click();
  await page
    .getByRole("button", { name: "Sign in with email", exact: true })
    .click();
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL("**/nav");
  await expect(
    page.getByRole("button", { name: "Open Books", exact: true }),
  ).toBeVisible();

  // Authentication bootstrap may intentionally probe anonymous endpoints first.
  consoleErrors.length = 0;
  pageErrors.length = 0;
  failedRequests.length = 0;
  failedResponses.length = 0;

  await page.goto("/reading");
  // The book switcher and the unit share this title.
  await page
    .getByRole("button", { name: new RegExp(`^Unit 01 ${fixtureTitle}\\b`) })
    .click();
  await expect(page.getByText("5 SENTENCES", { exact: true })).toBeVisible();
  await expect(page.getByText(/CSS semantics show/)).toBeVisible();
  await expect(page.getByText(/CSS vertical alignment shows/)).toBeVisible();

  for (const marker of hiddenMarkers) {
    await expect(page.getByText(marker, { exact: true })).toHaveCount(0);
  }

  const runtimeSemantics = await page
    .locator("em, strong, u, s, sup, sub")
    .evaluateAll((elements): RuntimeSemantic[] =>
      elements.map((element) => {
        const style = getComputedStyle(element);
        return {
          bottom: Number.parseFloat(style.bottom),
          fontSize: Number.parseFloat(style.fontSize),
          fontStyle: style.fontStyle,
          fontWeight: Number.parseInt(style.fontWeight, 10),
          tag: element.tagName.toLowerCase(),
          text: element.textContent ?? "",
          textDecorationLine: style.textDecorationLine,
          top: Number.parseFloat(style.top),
        };
      }),
    );

  const byTag = (tag: RuntimeSemantic["tag"]) =>
    runtimeSemantics.filter((semantic) => semantic.tag === tag);
  const joinedText = (tag: RuntimeSemantic["tag"]) =>
    byTag(tag)
      .map((semantic) => semantic.text)
      .join("");

  expect(joinedText("em")).toBe("italic proof");
  expect(byTag("em").every((semantic) => semantic.fontStyle === "italic")).toBe(
    true,
  );
  expect(joinedText("strong")).toBe("bold proof");
  expect(byTag("strong").every((semantic) => semantic.fontWeight >= 600)).toBe(
    true,
  );
  expect(joinedText("u")).toBe("underline proof");
  expect(
    byTag("u").every((semantic) =>
      semantic.textDecorationLine.includes("underline"),
    ),
  ).toBe(true);
  expect(joinedText("s")).toBe("strike proof");
  expect(
    byTag("s").every((semantic) =>
      semantic.textDecorationLine.includes("line-through"),
    ),
  ).toBe(true);

  const [superscript] = byTag("sup");
  const [subscript] = byTag("sub");
  expect(superscript?.text).toBe("2");
  expect(superscript?.fontSize).toBeLessThan(20);
  expect(superscript?.top).toBeLessThan(0);
  expect(subscript?.text).toBe("2");
  expect(subscript?.fontSize).toBeLessThan(20);
  expect(subscript?.bottom).toBeLessThan(0);

  await testInfo.attach("runtime-semantics", {
    body: Buffer.from(JSON.stringify(runtimeSemantics, null, 2)),
    contentType: "application/json",
  });
  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("epub-css-semantics-web.png"),
  });

  expect(pageErrors).toEqual([]);
  expect(failedRequests).toEqual([]);
  expect(failedResponses).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
