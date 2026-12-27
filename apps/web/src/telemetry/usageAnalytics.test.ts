import { expect, it } from "vitest";
import { WebUsageAnalytics } from "./usageAnalytics";
import type {
  AnalyticsConfiguration,
  AnalyticsAdmission,
} from "@noquitlingo/shared/telemetry";

it("uses an explicit self-hosted Web build without overriding Electron runtime isolation", async () => {
  const values = new Map<string, string>();
  const runtime = new WebUsageAnalytics(
    {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: (key) => {
        values.delete(key);
      },
    },
    () => "00000000-0000-4000-8000-000000000001",
  );
  const configuration: AnalyticsConfiguration = {
    mode: "self-hosted",
    backend: "https://owner.test/api",
    host: "https://analytics.owner.test",
    token: `phc_${"t".repeat(32)}`,
    environment: "staging",
    release: "self-hosted-test",
    recipient: "Owner analytics",
    privacyNotice: "https://owner.test/privacy",
    syntheticAccountIds: [],
  };
  const admission: AnalyticsAdmission = {
    mode: "cloud",
    backend: "https://owner.test/api",
    account: "123",
    admitted: true,
    platform: "web",
    isCurrent: () => true,
  };
  await runtime.admit(admission, configuration);
  expect(runtime.getDisclosure()).toMatchObject({
    captureOrigin: "https://analytics.owner.test",
  });
  expect(runtime.consent.snapshot()).toMatchObject({
    available: true,
    decision: "unset",
    collecting: false,
  });
  for (const patch of [
    { backend: "https://another-owner.test/api" },
    { platform: "desktop" as const },
    { platform: "desktop" as const, mode: "local-only" as const },
  ]) {
    await runtime.admit({ ...admission, ...patch }, configuration);
    expect(runtime.getDisclosure()).toBeNull();
    expect(runtime.consent.snapshot().available).toBe(false);
  }
  await runtime.admit(
    { ...admission, platform: "desktop", mode: "self-hosted" },
    configuration,
  );
  expect(runtime.getDisclosure()).toMatchObject({
    captureOrigin: "https://analytics.owner.test",
  });
  runtime.leave();
});
