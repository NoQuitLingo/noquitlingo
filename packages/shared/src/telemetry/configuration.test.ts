import { describe, expect, it } from "vitest";
import {
  resolveAnalyticsConfiguration,
  type AnalyticsConfiguration,
  type AnalyticsAdmission,
} from "./configuration";

const config: AnalyticsConfiguration = {
  mode: "cloud",
  backend: "https://service.test/installation/api/",
  host: "https://us.i.posthog.com",
  token: `phc_${"t".repeat(32)}`,
  environment: "staging",
  release: "release.1",
  recipient: "PostHog (US)",
  privacyNotice: "https://service.test/privacy",
  syntheticAccountIds: ["42"],
};
const admitted: AnalyticsAdmission = {
  mode: "cloud",
  backend: "https://service.test/installation/api",
  account: "123",
  admitted: true,
  platform: "web",
  isCurrent: () => true,
};

describe("explicit destination admission", () => {
  it("never applies cloud configuration to a different runtime/backend or an unadmitted identity", () => {
    expect(resolveAnalyticsConfiguration(null, admitted)).toBeNull();
    for (const patch of [
      { mode: "local-only" as const },
      { mode: "self-hosted" as const },
      { mode: "unset" as const },
      { backend: "https://service.test/another/api" },
      { backend: "https://other.test/installation/api" },
      { admitted: false },
      { account: null },
      { isCurrent: () => false },
    ])
      expect(
        resolveAnalyticsConfiguration(config, { ...admitted, ...patch }),
      ).toBeNull();
    expect(resolveAnalyticsConfiguration(config, admitted)).toMatchObject({
      context: {
        synthetic: false,
        account: "123",
        backend: "https://service.test/installation/api",
      },
      recipient: "PostHog (US)",
    });
    expect(
      resolveAnalyticsConfiguration(config, { ...admitted, account: "42" })!
        .context.synthetic,
    ).toBe(true);
    const selfHost = {
      ...config,
      mode: "self-hosted" as const,
      host: "https://analytics.owner.test",
    };
    expect(
      resolveAnalyticsConfiguration(selfHost, {
        ...admitted,
        mode: "self-hosted",
      })!.captureOrigin,
    ).toBe("https://analytics.owner.test");
  });

  it("fails closed for unsafe URLs, invalid release or missing recipient disclosure", () => {
    for (const patch of [
      { host: "http://us.i.posthog.com" },
      { host: "https://us.i.posthog.com/path?token=private" },
      { backend: "https://user:password@service.test/installation/api" },
      { privacyNotice: "javascript:alert(1)" },
      { recipient: "" },
      { release: "release?credential=private" },
      { token: "not-a-public-capture-token" },
      { syntheticAccountIds: [""] },
    ])
      expect(
        resolveAnalyticsConfiguration({ ...config, ...patch }, admitted),
      ).toBeNull();
  });
});
