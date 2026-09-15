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
const finish = (element: Element) =>
  fireEvent(
    element,
    // React uses the vendor event in jsdom, which has no native AnimationEvent.
    Object.assign(new Event("webkitAnimationEnd", { bubbles: true }), {
      animationName: "home-preview-enter",
    }),
  );
const card = (id: string) => screen.getByAltText(id).closest("button")!;
beforeEach(() => {
  scope = "account-a";
});

it("keeps the visible title/action until the replacement loads and fades, without remounting its image", () => {
  const open = vi.fn();
  const { rerender } = render(
    <HomePreviewCard source={source("old")} onOpen={open} />,
  );
  expect(card("old")).not.toHaveClass("home-preview-enter");
  rerender(<HomePreviewCard source={source("new")} onOpen={open} />);
  fireEvent.click(screen.getByRole("button", { name: "old" }));
  expect(open.mock.calls[0][0].id).toBe("old");
  expect(screen.queryByRole("button", { name: "new" })).toBeNull();
  expect(card("new")).not.toHaveClass("home-preview-enter");
  const image = screen.getByAltText("new");
  fireEvent.load(image);
  expect(card("old")).toHaveClass("home-preview-leave");
  expect(card("new")).toHaveClass("home-preview-enter");
  expect(card("old")).toBeDisabled();
  expect(card("new")).toBeDisabled();
  expect(screen.queryByRole("button", { name: "new" })).toBeNull();
  fireEvent.click(card("old"));
  fireEvent.click(card("new"));
  expect(open).toHaveBeenCalledTimes(1);

  // Child animations must not prematurely retire the outgoing layer.
  finish(image);
  expect(screen.getByAltText("old")).toBeInTheDocument();
  finish(card("new"));
  expect(screen.getByRole("button", { name: "new" })).toBeEnabled();
  expect(screen.getByAltText("new")).toBe(image);
  expect(screen.queryByAltText("old")).toBeNull();
  fireEvent.click(card("new"));
  expect(open.mock.calls[1][0].id).toBe("new");
});

it("keeps the outgoing cover mounted during the handoff instead of cutting directly to the next book", () => {
  const { rerender } = render(
    <HomePreviewCard source={source("old")} onOpen={() => {}} />,
  );
  const outgoing = screen.getByAltText("old");
  rerender(<HomePreviewCard source={source("new")} onOpen={() => {}} />);
  fireEvent.load(screen.getByAltText("new"));
  expect(outgoing).toBeInTheDocument();
  finish(card("new"));
  expect(outgoing).not.toBeInTheDocument();
});

it("keeps failed replacements hidden and the old card usable", () => {
  const open = vi.fn();
  const { rerender } = render(
    <HomePreviewCard source={source("old")} onOpen={open} />,
  );
  rerender(<HomePreviewCard source={source("failed")} onOpen={open} />);
  fireEvent.error(screen.getByAltText("failed"));
  expect(card("failed")).not.toHaveClass("home-preview-enter");
  fireEvent.click(screen.getByRole("button", { name: "old" }));
  expect(open.mock.calls[0][0].id).toBe("old");
});

it.each([false, true])(
  "retires previous-account cards immediately (mid-fade: %s)",
  (midFade) => {
    const { rerender } = render(
      <HomePreviewCard source={source("old")} onOpen={() => {}} />,
    );
    rerender(<HomePreviewCard source={source("pending")} onOpen={() => {}} />);
    const abandoned = card("pending");
    if (midFade) fireEvent.load(screen.getByAltText("pending"));
    scope = "account-b";
    rerender(<HomePreviewCard source={source("new")} onOpen={() => {}} />);
    finish(abandoned);
    expect(screen.queryByAltText("old")).toBeNull();
    expect(screen.queryByAltText("pending")).toBeNull();
    expect(screen.getByRole("button", { name: "new" })).toBeEnabled();
    expect(card("new")).not.toHaveClass("home-preview-enter");
  },
);

it("ignores completion from a superseded batch", () => {
  const { rerender } = render(
    <HomePreviewCard source={source("old")} onOpen={() => {}} />,
  );
  rerender(<HomePreviewCard source={source("abandoned")} onOpen={() => {}} />);
  const abandoned = screen.getByAltText("abandoned");
  rerender(<HomePreviewCard source={source("latest")} onOpen={() => {}} />);
  fireEvent.load(abandoned);
  expect(screen.getByRole("button", { name: "old" })).toBeEnabled();
  fireEvent.load(screen.getByAltText("latest"));
  finish(card("latest"));
  expect(screen.getByRole("button", { name: "latest" })).toBeEnabled();
});

it("can fade back to the already loaded outgoing card without another image load", () => {
  const { rerender } = render(
    <HomePreviewCard source={source("old")} onOpen={() => {}} />,
  );
  const outgoing = screen.getByAltText("old");
  fireEvent.load(outgoing);
  rerender(<HomePreviewCard source={source("new")} onOpen={() => {}} />);
  fireEvent.load(screen.getByAltText("new"));
  rerender(<HomePreviewCard source={source("old")} onOpen={() => {}} />);
  finish(card("new"));
  expect(card("old")).toHaveClass("home-preview-enter");
  finish(card("old"));
  expect(screen.getByAltText("old")).toBe(outgoing);
  expect(screen.getByRole("button", { name: "old" })).toBeEnabled();
  expect(screen.queryByAltText("new")).toBeNull();
});

it("still waits if a reselected initial cover has not loaded yet", () => {
  const { rerender } = render(
    <HomePreviewCard source={source("cold")} onOpen={() => {}} />,
  );
  rerender(<HomePreviewCard source={source("new")} onOpen={() => {}} />);
  fireEvent.load(screen.getByAltText("new"));
  rerender(<HomePreviewCard source={source("cold")} onOpen={() => {}} />);
  finish(card("new"));
  expect(card("cold")).not.toHaveClass("home-preview-enter");
  expect(screen.getByRole("button", { name: "new" })).toBeEnabled();
  fireEvent.load(screen.getByAltText("cold"));
  finish(card("cold"));
  expect(screen.getByRole("button", { name: "cold" })).toBeEnabled();
});

it("finishes an active fade before staging only the latest requested batch", () => {
  const { rerender } = render(
    <HomePreviewCard source={source("old")} onOpen={() => {}} />,
  );
  rerender(<HomePreviewCard source={source("fading")} onOpen={() => {}} />);
  const image = screen.getByAltText("fading");
  fireEvent.load(image);
  rerender(<HomePreviewCard source={source("skipped")} onOpen={() => {}} />);
  rerender(<HomePreviewCard source={source("latest")} onOpen={() => {}} />);
  expect(screen.queryByAltText("skipped")).toBeNull();
  expect(screen.queryByAltText("latest")).toBeNull();
  finish(card("fading"));
  expect(screen.getByAltText("fading")).toBe(image);
  expect(screen.getByRole("button", { name: "fading" })).toBeEnabled();
  expect(screen.queryByAltText("old")).toBeNull();
  fireEvent.load(screen.getByAltText("latest"));
  finish(card("latest"));
  expect(screen.getByRole("button", { name: "latest" })).toBeEnabled();
});
