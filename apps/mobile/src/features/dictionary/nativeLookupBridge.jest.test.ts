import { AppState, Platform } from "react-native";

jest.mock("expo", () => ({ requireOptionalNativeModule: jest.fn() }));
const first = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";
let id: string | null;
let bridge: typeof import("../../../modules/standalone-lookup");
let redirectSystemPath: (typeof import("../../../app/+native-intent"))["redirectSystemPath"];
const native = {
  getRequestId: jest.fn(),
  consume: jest.fn(),
  complete: jest.fn(),
  addListener: jest.fn(),
};
let appChanges: Set<() => void>;
let nativeChanges: Set<() => void>;
const app = AppState as unknown as { currentState: string };
const originalState = app.currentState;
const originalPlatform = Object.getOwnPropertyDescriptor(Platform, "OS")!;
let appSubscription: jest.SpyInstance;
beforeAll(() => {
  // Preserve the preset's real module graph and Expo Winter lazy globals. Only
  // the platform/port used by this binding is substituted, not all of RN.
  Object.defineProperty(Platform, "OS", {
    configurable: true,
    value: "android",
  });
  require("expo").requireOptionalNativeModule.mockReturnValue(native);
  bridge = require("../../../modules/standalone-lookup");
  redirectSystemPath =
    require("../../../app/+native-intent").redirectSystemPath;
  appSubscription = jest.spyOn(AppState, "addEventListener");
});
beforeEach(() => {
  id = first;
  app.currentState = "active";
  appChanges = new Set();
  nativeChanges = new Set();
  native.getRequestId.mockReset().mockImplementation(() => id);
  native.consume.mockReset().mockResolvedValue("synthetic selected expression");
  native.complete.mockReset().mockResolvedValue(true);
  native.addListener.mockReset().mockImplementation((_event, listener) => {
    nativeChanges.add(listener);
    return { remove: () => nativeChanges.delete(listener) };
  });
  appSubscription.mockImplementation((_event, listener) => {
    appChanges.add(listener);
    return { remove: () => appChanges.delete(listener) };
  });
});
afterAll(() => {
  appSubscription.mockRestore();
  app.currentState = originalState;
  Object.defineProperty(Platform, "OS", originalPlatform);
});

it("waits for foreground before consumption and removes both wait subscriptions", async () => {
  app.currentState = "background";
  const result = bridge.readNativeLookup(first);
  expect(native.consume).not.toHaveBeenCalled();
  app.currentState = "active";
  appChanges.forEach((listener) => listener());
  expect(await result).toBe("synthetic selected expression");
  expect(native.consume).toHaveBeenCalledWith(first);
  expect(appChanges.size + nativeChanges.size).toBe(0);
});

it("retires a background wait without consuming or replaying after reopen", async () => {
  app.currentState = "background";
  const result = bridge.readNativeLookup(first);
  id = null;
  nativeChanges.forEach((listener) => listener());
  expect(await result).toBeNull();
  app.currentState = "active";
  appChanges.forEach((listener) => listener());
  expect(native.consume).not.toHaveBeenCalled();
  expect(appChanges.size + nativeChanges.size).toBe(0);
});

it("discards a consumed completion from a replaced request", async () => {
  let finish!: (text: string) => void;
  native.consume.mockReturnValue(
    new Promise<string>((resolve) => {
      finish = resolve;
    }),
  );
  const result = bridge.readNativeLookup(first);
  id = second;
  finish("obsolete selection");
  expect(await result).toBeNull();
  expect(bridge.isNativeLookupCurrent(first)).toBe(false);
});

it("does not consume a restored nonce or complete a newer native owner", async () => {
  id = null;
  expect(await bridge.readNativeLookup(first)).toBeNull();
  id = second;
  expect(await bridge.completeNativeLookup(first, true)).toBe(false);
  expect(native.consume).not.toHaveBeenCalled();
  expect(native.complete).not.toHaveBeenCalled();
  expect(await bridge.completeNativeLookup(second, true)).toBe(true);
  expect(native.complete).toHaveBeenCalledWith(second, true);
});

it("cold-routes only the opaque native nonce and leaves ordinary warm links alone", () => {
  expect(redirectSystemPath({ path: "/", initial: true })).toBe(
    `/dictionary?externalLookupId=${first}`,
  );
  expect(
    redirectSystemPath({ path: "/reading/retained", initial: false }),
  ).toBe("/reading/retained");
  id = null;
  expect(redirectSystemPath({ path: "/", initial: true })).toBe("/");
  expect(bridge.externalLookupRequestId([first])).toBeNull();
});
