import { beforeAll, describe, expect, it } from "vitest";
import type { I18nRuntime } from "@lumoralingo/i18n";
import { createTestI18nRuntime } from "@lumoralingo/i18n/testing";

import {
  getPodcastSubscriptionErrorMessage as getLocalizedPodcastSubscriptionErrorMessage,
  type PodcastSubscriptionAction,
} from "./podcastSubscriptionFeedback";

let t: I18nRuntime["t"];

beforeAll(async () => {
  const runtime = await createTestI18nRuntime("en-US");
  t = runtime.t.bind(runtime);
});

const getPodcastSubscriptionErrorMessage = (
  error: unknown,
  action: PodcastSubscriptionAction,
) => getLocalizedPodcastSubscriptionErrorMessage(error, action, t);

describe("getPodcastSubscriptionErrorMessage", () => {
  it("turns network failures into an actionable connection message", () => {
    expect(
      getPodcastSubscriptionErrorMessage(
        new TypeError("Network request failed"),
        "subscribe",
      ),
    ).toBe("Check your internet connection and try again.");
  });

  it("explains when the account session needs attention", () => {
    expect(
      getPodcastSubscriptionErrorMessage(
        { status: 401, message: "Unauthorized" },
        "subscribe",
      ),
    ).toBe("Your session has expired. Sign in again, then try once more.");
  });

  it("maps RSS validation details to stable product copy", () => {
    expect(
      getPodcastSubscriptionErrorMessage(
        new Error("The RSS feed could not be parsed at /private/feed.xml"),
        "subscribe",
      ),
    ).toBe("This podcast feed couldn't be read. Check the feed and try again.");
  });

  it("uses a friendly fallback instead of a raw HTTP status", () => {
    expect(
      getPodcastSubscriptionErrorMessage(
        new Error("Request failed with status 500"),
        "unsubscribe",
      ),
    ).toBe("We couldn't unsubscribe from this podcast. Try again.");
  });
});
