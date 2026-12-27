import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  authService,
  type AccessTokenListener,
  type UserProfile,
} from "@noquitlingo/api";
import { useAuthStore } from "@noquitlingo/store";
import {
  UsageAnalytics,
  type AnalyticsConfiguration,
} from "@noquitlingo/shared/telemetry";
import { readMobileAnalyticsConfiguration } from "./configuration";
import { startMobileUsageAnalytics } from "./admission";
import {
  observeMobileActualAudio,
  setMobileActiveUseVisible,
} from "./invitationActivity";

vi.mock("./configuration", () => ({
  readMobileAnalyticsConfiguration: vi.fn(),
}));
const configuration: AnalyticsConfiguration = {
  mode: "cloud",
  backend: "https://service.test/api",
  host: "https://capture.test",
  token: `phc_${"t".repeat(32)}`,
  environment: "staging",
  release: "mobile-test",
  recipient: "Test recipient",
  privacyNotice: "https://service.test/privacy",
  syntheticAccountIds: [],
};
const user: UserProfile = {
  id: "account-a",
  email: "not-sent@example.test",
  username: null,
  avatar_url: null,
  role: "user",
  is_active: true,
  created_at: "2026-09-07T00:00:00Z",
};
let tokenChanged: AccessTokenListener;
let stop: (() => void) | undefined;

beforeEach(() => {
  useAuthStore.getState()._clearSession();
  vi.mocked(readMobileAnalyticsConfiguration).mockReturnValue(configuration);
  vi.spyOn(authService, "getBaseUrl").mockReturnValue(configuration.backend);
  vi.spyOn(authService, "subscribeAccessToken").mockImplementation(
    (listener) => {
      tokenChanged = listener;
      return () => {};
    },
  );
});
afterEach(() => {
  stop?.();
  stop = undefined;
  useAuthStore.getState()._clearSession();
  vi.restoreAllMocks();
});
async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
function publish(id = user.id) {
  useAuthStore.setState({
    user: { ...user, id },
    isInitialized: true,
    isLoading: false,
    retainedLocalAccess: false,
    displayUntil: Date.now() + 60_000,
    remoteAdmission: () => true,
  });
}
function harness() {
  const values = new Map<string, string>();
  let next = 1;
  const transport = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
  const owner = new UsageAnalytics({
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: (key) => {
        values.delete(key);
      },
    },
    randomUUID: () =>
      `00000000-0000-4000-8000-${(next++).toString(16).padStart(12, "0")}`,
    transport,
  });
  const module = { getMobileUsageAnalytics: () => owner };
  const load = vi.fn(async () => module);
  return { owner, values, transport, module, load };
}

it("does not load optional runtime for cached, retained, unverified or unconfigured admission", async () => {
  const h = harness();
  stop = startMobileUsageAnalytics(h.load);
  publish();
  useAuthStore.setState({ remoteAdmission: null });
  await settle();
  // The first valid publication's pending import was fenced by cached identity.
  expect(h.owner.consent.snapshot().available).toBe(false);
  h.load.mockClear();
  useAuthStore.setState({
    retainedLocalAccess: true,
    remoteAdmission: () => true,
  });
  useAuthStore.setState({
    retainedLocalAccess: false,
    user: { ...user, email_verification_required: true, is_verified: false },
  });
  vi.mocked(readMobileAnalyticsConfiguration).mockReturnValue(null);
  publish();
  await settle();
  expect(h.load).not.toHaveBeenCalled();
  expect(h.values.size).toBe(0);
  expect(h.transport).not.toHaveBeenCalled();
});

it("fences pending imports across account A→B→A and preserves a current-owner refresh", async () => {
  const h = harness();
  let resolve!: (module: typeof h.module) => void;
  h.load.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  publish();
  stop = startMobileUsageAnalytics(h.load);
  publish("account-b");
  await settle();
  await h.owner.choose("denied");
  publish();
  await settle();
  expect(h.owner.consent.snapshot().decision).toBe("unset");
  await h.owner.choose("granted");
  const attempt = h.owner.learning.start("reading")!;
  useAuthStore.setState({ user: { ...user, username: "updated" } });
  resolve(h.module);
  await settle();
  h.owner.learning.ready(attempt);
  expect(h.owner.consent.snapshot().collecting).toBe(true);
  const queued = [...h.values.entries()].find(([key]) =>
    key.includes(":queue:"),
  )?.[1];
  expect(queued).toContain("reading_ready");
  expect(queued).not.toContain("updated");
  expect(h.transport).not.toHaveBeenCalled();
});

it("aborts native transport and purges only optional work synchronously on credential retirement", async () => {
  const h = harness();
  h.values.set("functional-progress", "kept");
  publish();
  stop = startMobileUsageAnalytics(h.load);
  await settle();
  expect(h.owner.consent.snapshot().collecting).toBe(false);
  await h.owner.choose("granted");
  h.owner.learning.start("reading");
  const flushing = h.owner.consent.flush();
  await vi.waitFor(() => expect(h.transport).toHaveBeenCalledTimes(1));
  const init = h.transport.mock.calls[0][1]!;
  expect(init).toMatchObject({
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  tokenChanged(null);
  expect(init.signal?.aborted).toBe(true);
  expect(h.owner.consent.snapshot().available).toBe(false);
  expect([...h.values.keys()].some((key) => key.includes(":queue:"))).toBe(
    false,
  );
  expect(h.values.get("functional-progress")).toBe("kept");
  await flushing;
});

it("keeps local background eligibility across online expiry and refresh, never across identity suspension", async () => {
  const h = harness();
  let identityCurrent = true;
  let elapsed = 0;
  vi.spyOn(authService, "getSessionScope").mockReturnValue("scope-a");
  vi.spyOn(authService, "captureLocalAdmissionGuard").mockReturnValue(
    () => identityCurrent,
  );
  useAuthStore.setState({ sessionScope: "scope-a" });
  publish();
  stop = startMobileUsageAnalytics(h.load);
  await settle();
  const read = vi.fn(() => ({
    epoch: "native-a",
    sampledAtMs: 20_000 + elapsed,
    actualPlayingMs: elapsed,
  }));
  const audio = observeMobileActualAudio(read, () => identityCurrent);
  try {
    // JS slept while native playback continued past the short online lease.
    useAuthStore.setState({
      displayUntil: Date.now() - 1,
      retainedLocalAccess: true,
      remoteAdmission: null,
    });
    tokenChanged(null);
    elapsed = 60 * 60 * 1000;
    setMobileActiveUseVisible(true);
    expect(h.owner.getDisclosure()).toBeNull();
    expect(h.owner.consent.snapshot().available).toBe(false);
    publish(); // Same local identity, renewed remote proof, no new audio baseline.
    await settle();
    elapsed += 60 * 60 * 1000;
    audio.checkpoint();
    const saved = () =>
      JSON.parse(h.values.get("noquitlingo:analytics:invitation:v1")!);
    expect(saved()).toEqual({
      version: 1,
      activeMs: 7_200_000,
      offered: false,
    });
    useAuthStore.getState()._bindSession("scope-b"); // Store suspended before API rebind.
    const readsBeforeRetirement = read.mock.calls.length;
    identityCurrent = false;
    elapsed += 60 * 60 * 1000;
    audio.checkpoint();
    expect(read).toHaveBeenCalledTimes(readsBeforeRetirement);
    expect(saved().activeMs).toBe(7_200_000);
    expect(h.transport).not.toHaveBeenCalled();
    expect([...h.values.keys()].some((key) => key.includes(":queue:"))).toBe(
      false,
    );
  } finally {
    audio.dispose();
    setMobileActiveUseVisible(false);
  }
});

it("does not admit a cloud destination for a different selected server or a synthetic account", async () => {
  const h = harness();
  vi.mocked(authService.getBaseUrl).mockReturnValue("https://other.test/api");
  publish();
  stop = startMobileUsageAnalytics(h.load);
  await settle();
  expect(h.owner.getDisclosure()).toBeNull();
  expect(h.owner.consent.snapshot().available).toBe(false);
  vi.mocked(authService.getBaseUrl).mockReturnValue(configuration.backend);
  vi.mocked(readMobileAnalyticsConfiguration).mockReturnValue({
    ...configuration,
    syntheticAccountIds: [user.id],
  });
  publish();
  await settle();
  expect(h.owner.getDisclosure()).toBeNull();
  expect(h.values.size).toBe(0);
});
