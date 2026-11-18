import { afterEach, expect, it, vi } from "vitest";
import { fetch as nativeFetch } from "expo/fetch";
import { getMobileUsageAnalytics } from "./usageAnalytics";
import { readMobileAnalyticsConfiguration } from "./configuration";

vi.mock("expo/fetch", () => ({
  fetch: vi.fn(async () => new Response(null, { status: 204 })),
}));
afterEach(() => {
  getMobileUsageAnalytics()?.leave();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("keeps default builds off and uses only the native privacy transport after an explicit grant", async () => {
  vi.stubEnv("EXPO_PUBLIC_USAGE_ANALYTICS_MODE", "");
  expect(getMobileUsageAnalytics()).toBeNull();
  for (const [key, value] of Object.entries({
    MODE: "cloud",
    BACKEND: "https://service.test/api",
    HOST: "https://capture.test",
    TOKEN: `phc_${"t".repeat(32)}`,
    ENVIRONMENT: "staging",
    RELEASE: "native-transport-test",
    RECIPIENT: "Test recipient",
    PRIVACY_NOTICE: "https://service.test/privacy",
    SYNTHETIC_ACCOUNTS: "",
  }))
    vi.stubEnv(`EXPO_PUBLIC_USAGE_ANALYTICS_${key}`, value);
  const globalTransport = vi.fn();
  vi.stubGlobal("fetch", globalTransport);
  const owner = getMobileUsageAnalytics()!;
  await owner.admit(
    {
      mode: "cloud",
      backend: "https://service.test/api",
      account: "123",
      admitted: true,
      platform: "ios",
      isCurrent: () => true,
    },
    readMobileAnalyticsConfiguration(),
  );
  expect(owner.learning.start("reading")).toBeNull();
  expect(nativeFetch).not.toHaveBeenCalled();
  await owner.choose("granted");
  owner.learning.start("reading");
  await owner.consent.flush();
  expect(nativeFetch).toHaveBeenCalledTimes(1);
  expect(nativeFetch).toHaveBeenCalledWith(
    "https://capture.test/batch/",
    expect.objectContaining({
      method: "POST",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" },
      signal: expect.any(AbortSignal),
    }),
  );
  expect(globalTransport).not.toHaveBeenCalled();
  owner.leave();
});
