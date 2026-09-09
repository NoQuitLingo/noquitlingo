import React from "react";
import {
  cleanupAsync,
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
it("uses the scoped cover owner and withholds a New badge when preview progress is unknown", async () => {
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
  expect(screen.getByText("Continue")).toBeTruthy();
});
