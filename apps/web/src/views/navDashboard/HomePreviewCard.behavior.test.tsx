import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { HomePreviewCard } from "./HomePreviewCard";
import type { SourceCard } from "./types";

let scope = "account-a";
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => ({ getScope: () => scope }),
}));
vi.mock("./coverCard", () => ({
  CoverCard: ({
    item,
    onCoverReady,
  }: {
    item: SourceCard;
    onCoverReady?: () => void;
  }) => <img alt={item.title} onLoad={onCoverReady} />,
}));
const source = (id: string) =>
  ({ id, title: id, coverImage: `${id}.jpg` }) as SourceCard;
beforeEach(() => {
  scope = "account-a";
});

it("keeps the visible title/action until the replacement loads, without remounting its image", () => {
  const open = vi.fn();
  const { rerender } = render(
    <HomePreviewCard source={source("old")} onOpen={open} />,
  );
  rerender(<HomePreviewCard source={source("new")} onOpen={open} />);
  fireEvent.click(screen.getByRole("button", { name: "old" }));
  expect(open.mock.calls[0][0].id).toBe("old");
  expect(screen.queryByRole("button", { name: "new" })).toBeNull();
  const image = screen.getByAltText("new");
  fireEvent.load(image);
  expect(screen.getByRole("button", { name: "new" })).toBeVisible();
  expect(screen.getByAltText("new")).toBe(image);
  expect(screen.queryByAltText("old")).toBeNull();
});

it("retires previous-account cards immediately", () => {
  const { rerender } = render(
    <HomePreviewCard source={source("old")} onOpen={() => {}} />,
  );
  scope = "account-b";
  rerender(<HomePreviewCard source={source("new")} onOpen={() => {}} />);
  expect(screen.queryByAltText("old")).toBeNull();
  expect(screen.getByRole("button", { name: "new" })).toBeVisible();
});

it("ignores completion from a superseded batch", () => {
  const { rerender } = render(
    <HomePreviewCard source={source("old")} onOpen={() => {}} />,
  );
  rerender(<HomePreviewCard source={source("abandoned")} onOpen={() => {}} />);
  const abandoned = screen.getByAltText("abandoned");
  rerender(<HomePreviewCard source={source("latest")} onOpen={() => {}} />);
  fireEvent.load(abandoned);
  expect(screen.getByRole("button", { name: "old" })).toBeVisible();
  fireEvent.load(screen.getByAltText("latest"));
  expect(screen.getByRole("button", { name: "latest" })).toBeVisible();
});
