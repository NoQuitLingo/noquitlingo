// Fixed, content-free observations. Never persist the native UI tree or raw logs.
export async function observeNativeUi(
  pattern,
  describe,
  delay,
  required = true,
) {
  for (let i = 0; i < 15; i++) {
    const tree = await describe();
    if (
      /keeps stopping|Something went wrong|Unable to resolve module/.test(tree)
    )
      throw new Error("Native app blocker");
    if (pattern.test(tree)) return tree;
    await delay(400);
  }
  if (required) throw new Error(`Native UI did not reach ${pattern}`);
  return null;
}

const phases = new Set([
  "js-entry",
  "root-module",
  "platform-ready",
  "i18n-ready",
  "root-content-mount",
  "auth-runtime-start",
  "auth-runtime-ready",
  "auth-initialize-ready",
  "auth-admitted",
  "fonts-ready",
  "shell-layout",
  "home-route-selected",
  "books-route-selected",
  "splash-hide-request",
  "splash-hide-resolved",
  "home-route-mount",
  "home-focus",
  "home-navigation-press",
  "books-navigation-press",
  "home-metadata-admitted",
  "home-metadata-commit",
  "home-artwork-display",
  "books-route-mount",
  "books-focus",
  "books-metadata-admitted",
  "books-metadata-commit",
  "books-card-layout",
  "books-artwork-display",
]);
export function parseStartupLog(text) {
  const events = [];
  for (const line of text.split("\n")) {
    const match = line.match(/\[NoQuitLingoStartup\].*?(\{.*\})/);
    if (!match) continue;
    try {
      const value = JSON.parse(match[1]);
      if (
        !phases.has(value.phase) ||
        !Number.isInteger(value.sequence) ||
        value.sequence < 1 ||
        value.sequence > 64 ||
        !Number.isFinite(value.wallMs) ||
        value.wallMs <= 0 ||
        !Number.isFinite(value.elapsedMs) ||
        value.elapsedMs < 0
      )
        continue;
      events.push({
        phase: value.phase,
        sequence: value.sequence,
        wallMs: value.wallMs,
        elapsedMs: value.elapsedMs,
      });
      if (events.length === 64) break;
    } catch {
      /* Ignore non-protocol messages, without retaining their content. */
    }
  }
  return events;
}
export function summarizeNativeUi(tree) {
  const homeTab =
    tree.split("\n").find((line) => line.includes('id="mobile-tab-home"')) ??
    "";
  return {
    homeTabPresent: Boolean(homeTab),
    homeTabSelected: /\bselected\b/.test(homeTab),
    homeScrollPresent: tree.includes('id="mobile-home-scroll"'),
    readingHeaderPresent: tree.includes(
      'id="mobile-home-collection-header-reading"',
    ),
    bookDetailsPresent: tree.includes("Study Modes"),
    shelfActionPresent: /"Open .+ details"/.test(tree),
    signInPresent: tree.includes('id="login-submit-button"'),
    devLauncherPresent: tree.includes("Development Build"),
    devMenuPresent: /Reload|Open JS debugger/.test(tree),
    appBlocker:
      /keeps stopping|Something went wrong|Unable to resolve module/.test(tree),
  };
}
export function parseLaunchTiming(text) {
  const start = text.match(/^\s*(\d{13})\s*$/m);
  const total = text.match(/^TotalTime:\s*(\d+)/m);
  return {
    deviceLaunchMs: start ? Number(start[1]) : null,
    androidInitialDisplayMs: total ? Number(total[1]) : null,
  };
}
