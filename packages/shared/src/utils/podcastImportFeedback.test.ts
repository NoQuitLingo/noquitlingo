import { beforeAll, describe, expect, it } from "vitest";
import { createTestI18nRuntime } from "@lumoralingo/i18n/testing";

import {
  formatPodcastImportSummary as formatLocalizedPodcastImportSummary,
  getPodcastFeedHost,
  getPodcastImportIssueLabel as getLocalizedPodcastImportIssueLabel,
  getPodcastImportIssueMessage as getLocalizedPodcastImportIssueMessage,
  type PodcastImportCounts,
  type PodcastImportFeedbackLocalization,
} from "./podcastImportFeedback";

let localization: PodcastImportFeedbackLocalization;

beforeAll(async () => {
  const runtime = await createTestI18nRuntime("en-US");
  localization = {
    formatter: runtime.formatter,
    t: runtime.t.bind(runtime),
  };
});

const formatPodcastImportSummary = (counts: PodcastImportCounts) =>
  formatLocalizedPodcastImportSummary(counts, localization);
const getPodcastImportIssueMessage = (issue: unknown) =>
  getLocalizedPodcastImportIssueMessage(issue, localization.t);
const getPodcastImportIssueLabel = (title: unknown) =>
  getLocalizedPodcastImportIssueLabel(
    title,
    localization.t("podcast:import.issueLabel"),
  );

describe("podcast import feedback", () => {
  it("formats counts without item(s) grammar", () => {
    expect(
      formatPodcastImportSummary({ imported: 1, skipped: 2, failed: 1 }),
    ).toBe(
      "1 imported subscription · 2 existing subscriptions · 1 subscription needing attention",
    );
  });

  it.each([
    [
      "certificate verify failed for https://private.example/feed",
      "This podcast's secure connection couldn't be verified.",
    ],
    [
      "ConnectTimeout https://private.example/feed?token=secret",
      "This podcast couldn't be reached. Try importing it again later.",
    ],
    ["HTTP 404", "This podcast couldn't be found."],
    ["malformed XML", "This subscription format couldn't be read."],
    [
      "ENOENT C:\\private\\feed.xml token=secret",
      "This podcast couldn't be imported. Try again later.",
    ],
  ])("maps raw issue %s to safe copy", (raw, expected) => {
    const result = getPodcastImportIssueMessage(raw);
    expect(result).toBe(expected);
    expect(result).not.toContain("private.example");
    expect(result).not.toContain("secret");
    expect(result).not.toContain("ENOENT");
  });

  it("uses a stable label instead of a URL, path, or credential-like title", () => {
    expect(getPodcastImportIssueLabel("Daily English")).toBe("Daily English");
    expect(
      getPodcastImportIssueLabel(
        "https://private.example/feed?access_token=secret",
      ),
    ).toBe("Podcast subscription");
    expect(getPodcastImportIssueLabel("C:\\private\\feed.xml")).toBe(
      "Podcast subscription",
    );
    expect(getPodcastImportIssueLabel("/Users/learner/private/feed.xml")).toBe(
      "Podcast subscription",
    );
    expect(
      getPodcastImportIssueLabel("\\\\private-server\\feeds\\daily.xml"),
    ).toBe("Podcast subscription");
    expect(getPodcastImportIssueLabel("feeds.private.example/daily.xml")).toBe(
      "Podcast subscription",
    );
    expect(getPodcastImportIssueLabel("authorization: Bearer secret")).toBe(
      "Podcast subscription",
    );
    expect(getPodcastImportIssueLabel("News / Culture")).toBe("News / Culture");
  });

  it("shows only a feed host, never credentials, query parameters, or paths", () => {
    expect(
      getPodcastFeedHost(
        "https://reader:secret@podcasts.example/private/feed?token=secret",
      ),
    ).toBe("podcasts.example");
    expect(getPodcastFeedHost("file:///private/feed.xml")).toBeNull();
  });
});
