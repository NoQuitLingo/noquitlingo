import assert from "node:assert/strict";
import test from "node:test";
import { loadDesktopTs } from "./test-helpers/typescript-runtime.mjs";

const { createDeepLinkDispatcher, handleDeepLink, findDeepLinkFromArgs } =
  loadDesktopTs("main/deepLinkProtocol.ts", {}, { URL });
const complete = "noquitlingo://auth/complete";

function deliver(rawDeepLink, window) {
  return handleDeepLink({
    rawDeepLink,
    getMainWindow: () => window,
    createMainWindow: () => assert.fail("unexpected window creation"),
    resolveAppUrl: () => assert.fail("unexpected renderer navigation"),
    logDesktop: () => assert.fail("unexpected callback logging"),
  });
}

test("ordinary deep links wait for service readiness but provider returns never replay", () => {
  const destinations = [];
  let ready = true;
  const links = createDeepLinkDispatcher(
    () => ready,
    (link) => destinations.push(link),
  );
  links.dispatch("noquitlingo://home");
  ready = false;
  links.dispatch("noquitlingo://review");
  links.dispatch(complete);
  links.flush();
  assert.deepEqual(destinations, ["noquitlingo://home"]);
  ready = true;
  links.flush();
  links.flush();
  assert.deepEqual(destinations, [
    "noquitlingo://home",
    "noquitlingo://review",
  ]);
});

test("duplicate desktop returns reveal the same window without reloading it", async () => {
  let minimized = true;
  let visible = false;
  let focused = false;
  const window = {
    isDestroyed: () => false,
    isMinimized: () => minimized,
    restore() {
      minimized = false;
    },
    show() {
      visible = true;
    },
    focus() {
      focused = true;
    },
    loadURL: () => assert.fail("unexpected reload"),
  };
  await deliver(findDeepLinkFromArgs(["app.exe", "--", complete]), window);
  assert(!minimized && visible && focused);
  await deliver(complete, window);
});

test("a cold or late return cannot create a window or resume sign-in", async () => {
  await deliver(complete, null);
  await deliver(complete, { isDestroyed: () => true });
});

test("non-exact returns never reach focus, logs or navigation", async () => {
  for (const link of [
    `${complete}?code=fixture`,
    `${complete}#`,
    `${complete}/`,
    "noquitlingo:///auth/complete",
    "noquitlingo://user@auth/complete",
    "noquitlingo://auth/provider-return?receipt=fixture",
    "lumoralingo://auth/complete",
    "https://web.test/auth/complete",
  ]) {
    await deliver(link, { isDestroyed: () => false });
  }
});
