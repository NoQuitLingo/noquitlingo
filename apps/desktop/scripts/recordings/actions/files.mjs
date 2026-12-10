export async function chooseDesktopFiles(page, trigger, paths) {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    trigger.click(),
  ]);
  await chooser.setFiles(paths);
}
