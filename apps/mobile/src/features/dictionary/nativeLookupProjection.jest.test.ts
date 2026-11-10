import { Platform } from "react-native";
import {
  holdNativeLookupProjection,
  retireNativeLookupProjection,
  startNativeLookupProjection,
  type NativeLookupPresentation,
} from "./nativeLookupProjection";

const mockPublish = jest.fn();
const mockRetire = jest.fn();
const mockCredential = jest.fn();
const mockAuthListeners = new Set<
  (next: typeof mockAuth, previous: typeof mockAuth) => void
>();
const mockTokenListeners = new Set<() => void>();
let mockRuntime = 0;
let mockAuth = {
  isInitialized: true,
  user: { id: "verified-user" },
  sessionScope: "account-scope",
  remoteAdmission: () => true,
};
const originalPlatform = Object.getOwnPropertyDescriptor(Platform, "OS")!;
beforeAll(() =>
  Object.defineProperty(Platform, "OS", { configurable: true, value: "ios" }),
);
afterAll(() => Object.defineProperty(Platform, "OS", originalPlatform));
jest.mock("@lumoralingo/api", () => ({
  authService: {
    getSessionScope: () => "account-scope",
    getBaseUrl: () => "https://lookup.invalid",
    captureRuntimeGuard: () => {
      const epoch = mockRuntime;
      return () => epoch === mockRuntime;
    },
    captureLocalAdmissionGuard: () => () => true,
    getStoredAccessTokenProjection: () => mockCredential(),
    subscribeAccessToken: (callback: () => void) => {
      mockTokenListeners.add(callback);
      return () => mockTokenListeners.delete(callback);
    },
  },
}));
jest.mock("@lumoralingo/store", () => ({
  useAuthStore: {
    getState: () => mockAuth,
    subscribe: (
      callback: (next: typeof mockAuth, previous: typeof mockAuth) => void,
    ) => {
      mockAuthListeners.add(callback);
      return () => mockAuthListeners.delete(callback);
    },
  },
  useSettingsStore: {
    getState: () => ({
      enabledDictionarySourceSelectionExplicit: true,
      enabledDictionarySourceIds: [],
    }),
  },
}));
jest.mock("../../../modules/local-dictionaries", () => ({
  publishNativeLookupState: (...args: unknown[]) => mockPublish(...args),
  retireNativeLookupState: () => mockRetire(),
}));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { resolve, promise };
}
const palette = {
  background: "#111111ff",
  card: "#222222ff",
  foreground: "#ffffffff",
  secondary: "#ddddddff",
  muted: "#aaaaaaff",
  border: "#444444ff",
  primaryBackground: "#ffffffff",
  primaryForeground: "#111111ff",
  selectedBackground: "#333333ff",
  error: "#ff0000ff",
};
const presentation: NativeLookupPresentation = {
  version: 1,
  locale: "en-US",
  explanationLocale: "en-US",
  themePreference: "system",
  light: palette,
  dark: palette,
  strings: { title: "Look up" },
};
let stop: (() => void) | undefined;
beforeEach(() => {
  jest.clearAllMocks();
  mockAuthListeners.clear();
  mockTokenListeners.clear();
  mockRuntime++;
  mockAuth = { ...mockAuth, remoteAdmission: () => true };
});
afterEach(() => {
  const previous = mockAuth;
  mockAuth = { ...mockAuth, remoteAdmission: () => false };
  mockAuthListeners.forEach((callback) => callback(mockAuth, previous));
  stop?.();
  stop = undefined;
});

it("publishes local settings immediately and separates credentials, retaining the projection after unmount", async () => {
  const credential = deferred<{ accessToken: string; expiresAt: number }>();
  mockCredential.mockReturnValue(credential.promise);
  stop = startNativeLookupProjection(presentation);
  expect(mockPublish).toHaveBeenCalledWith(expect.any(String), null, null);
  const raw = mockPublish.mock.calls[0][0];
  expect(JSON.parse(raw)).toMatchObject({
    serverSourceIds: [],
    accountScope: "account-scope",
  });
  credential.resolve({ accessToken: "private-access", expiresAt: 9_000_000 });
  await Promise.resolve();
  expect(mockPublish).toHaveBeenLastCalledWith(
    raw,
    "private-access",
    9_000_000,
  );
  expect(raw).not.toContain("private-access");
  const retired = mockRetire.mock.calls.length;
  stop();
  stop = undefined;
  expect(mockRetire).toHaveBeenCalledTimes(retired);
});

it("rejects a held read after synchronous retirement, before auth teardown changes its runtime", async () => {
  const credential = deferred<{ accessToken: string; expiresAt: number }>();
  mockCredential.mockReturnValue(credential.promise);
  stop = startNativeLookupProjection(presentation);
  retireNativeLookupProjection();
  // A refresh notification while the old store still appears admitted must
  // not start another credential projection after the explicit retirement.
  mockTokenListeners.forEach((callback) => callback());
  credential.resolve({ accessToken: "retired-access", expiresAt: 9_000_000 });
  await Promise.resolve();
  expect(mockPublish.mock.calls.every(([, token]) => token === null)).toBe(
    true,
  );
});

it("holds retirement across awaited logout cleanup even if the old account is reverified meanwhile", async () => {
  mockCredential.mockResolvedValue({
    accessToken: "reverified-access",
    expiresAt: 9_000_000,
  });
  stop = startNativeLookupProjection(presentation);
  const release = holdNativeLookupProjection();
  for (const admitted of [false, true]) {
    const previous = mockAuth;
    mockAuth = { ...mockAuth, remoteAdmission: () => admitted };
    mockAuthListeners.forEach((callback) => callback(mockAuth, previous));
  }
  mockTokenListeners.forEach((callback) => callback());
  await Promise.resolve();
  expect(mockPublish.mock.calls.every(([, token]) => token === null)).toBe(
    true,
  );
  release();
  await Promise.resolve();
  expect(mockPublish).toHaveBeenLastCalledWith(
    expect.any(String),
    "reverified-access",
    9_000_000,
  );
});

it("does not let an older credential read overwrite a newer token projection in the same account", async () => {
  const old = deferred<{ accessToken: string; expiresAt: number }>();
  mockCredential
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ accessToken: "new-access", expiresAt: 9_000_000 });
  stop = startNativeLookupProjection(presentation);
  mockTokenListeners.forEach((callback) => callback());
  await Promise.resolve();
  old.resolve({ accessToken: "old-access", expiresAt: 8_000_000 });
  await Promise.resolve();
  expect(
    mockPublish.mock.calls
      .filter(([, token]) => token !== null)
      .map(([, token]) => token),
  ).toEqual(["new-access"]);
});
