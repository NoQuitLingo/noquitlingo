export async function openDesktopSection(page, { name, pathname, ready }) {
  const origin = new URL(page.url()).origin;
  const nav = page.locator("[data-noquitlingo-app-top-nav]");
  const control = nav
    .getByRole("link", { name })
    .or(nav.getByRole("button", { name }))
    .filter({ visible: true })
    .first();

  await control.waitFor({ state: "visible" });
  await control.click();
  await page.waitForURL(
    (url) => url.origin === origin && url.pathname === pathname,
  );
  if (ready) await ready.waitFor({ state: "visible" });
}
