import React from "react";
import { fireEvent, screen } from "@testing-library/react-native";

import { renderWithProviders } from "../../test/renderWithProviders";
import { PodcastImportReportSurface } from "./PodcastImportReportSurface";

describe("PodcastImportReportSurface", () => {
  it("shows retained-work guidance without exposing feed credentials or paths", () => {
    const onClose = jest.fn();

    renderWithProviders(
      <PodcastImportReportSurface
        onClose={onClose}
        report={{
          imported: 8,
          skipped: 2,
          failed: 2,
          total: 12,
          errors: [
            {
              title: "https://user:secret@private.example/feed.xml",
              rss_url:
                "https://user:secret@language.example:8443/private/feed.xml?token=hidden",
              error: "Network request failed from C:\\private\\feed.xml",
            },
            {
              title: "Daily Listening",
              rss_url: "https://listen.example.com/show/feed.xml",
              error: "Malformed XML with provider payload details",
            },
          ],
        }}
      />,
    );

    expect(
      screen.getByText(
        "8 imported subscriptions · 2 existing subscriptions · 2 subscriptions needing attention",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Some subscriptions may be temporarily unavailable or require access. Your other subscriptions were kept.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Podcast subscription")).toBeTruthy();
    expect(screen.getByText("language.example")).toBeTruthy();
    expect(screen.getByText("Daily Listening")).toBeTruthy();
    expect(screen.getByText("listen.example.com")).toBeTruthy();
    expect(
      screen.queryByText(/user:secret|token=hidden|C:\\private/),
    ).toBeNull();

    fireEvent.press(screen.getByLabelText("Close subscription import results"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
