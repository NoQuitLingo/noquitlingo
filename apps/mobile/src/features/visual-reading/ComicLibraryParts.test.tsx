import React from "react";
import {
  act,
  cleanupAsync,
  fireEvent,
  renderAsync,
  screen,
} from "@testing-library/react-native/pure";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("../../components/CachedCoverImage", async () => {
  const React = await import("react");
  return {
    CachedCoverImage: (props: object) =>
      React.createElement("CachedCoverImage", props),
  };
});
vi.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (path: string) => `https://backend.test${path}`,
  isProtectedAssetUrl: () => true,
}));
import { ComicLibraryCard } from "./ComicLibraryParts";
afterEach(async () => {
  await cleanupAsync();
});
it("uses the scoped cover owner without state labels or actions below the cover", async () => {
  await renderAsync(
    <ComicLibraryCard
      item={{
        id: "one",
        title: "Comic",
        page_count: 8,
        thumbnail_url: "/api/cover",
        progressKnown: false,
      }}
      imageAuthToken="runtime-token"
      onOpen={vi.fn()}
      onStartOcrJob={vi.fn()}
    />,
  );
  const cover = screen.UNSAFE_getByType("CachedCoverImage" as never);
  expect(cover.props.source).toMatchObject({
    uri: "https://backend.test/api/cover",
    headers: { Authorization: "Bearer runtime-token" },
  });
  expect(cover.props.source.uri).not.toContain("runtime-token");
  expect(screen.queryByText("New")).toBeNull();
  expect(screen.queryByText("Start reader")).toBeNull();
  expect(screen.queryByText("Continue")).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByText("8 pages")).toBeTruthy();
  expect(screen.getByText("ZIP")).toBeTruthy();
  expect(screen.queryByText("ZIP comic")).toBeNull();
  expect(screen.getByLabelText("Comic")).toBeTruthy();
  expect(screen.queryByLabelText("Start OCR for Comic")).toBeNull();
  await act(async () => {
    fireEvent.press(screen.getByLabelText("More options for Comic"));
  });
  expect(screen.getByLabelText("Start OCR for Comic")).toBeTruthy();
});

it("places safe comic problem copy on the cover and disables opening", async () => {
  await renderAsync(
    <ComicLibraryCard
      item={{
        id: "broken",
        title: "Broken Comic",
        format: "rar",
        page_count: 0,
        metadata: { problem_reason: "unsupported_format" },
      }}
      imageAuthToken={null}
      onOpen={vi.fn()}
      onStartOcrJob={vi.fn()}
    />,
  );

  expect(screen.getByText("Unsupported format")).toBeTruthy();
  expect(
    screen.getByLabelText("Broken Comic. Unsupported format").props
      .accessibilityState,
  ).toEqual({ disabled: true });
  expect(screen.queryByLabelText("Start OCR for Broken Comic")).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
});
