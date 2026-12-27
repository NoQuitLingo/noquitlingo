import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { NativeModules, Platform } from "react-native";
import { ReduceMotion, withTiming } from "react-native-reanimated";
import { HomePreviewCard } from "./HomePreviewCard";
import type { SourceCard } from "../navTypes";

let mockScope = "account-a";
let mockReducedMotion = false;
let mockCompletions: Array<(finished: boolean) => void> = [];

jest.mock("../../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => mockScope,
}));
jest.mock("../../../components/nav/NavCards", () => ({
  CoverCard: ({
    title,
    typeLabel,
    formatBadge,
    showTypeLabel = true,
    onCoverReady,
  }: {
    title: string;
    typeLabel: string;
    formatBadge?: string;
    showTypeLabel?: boolean;
    onCoverReady?: () => void;
  }) => {
    const { Text, View } = require("react-native");
    return (
      <View testID={`cover-${title}`} onDisplay={onCoverReady}>
        {formatBadge ? (
          <Text>{formatBadge}</Text>
        ) : showTypeLabel ? (
          <Text>{typeLabel}</Text>
        ) : null}
      </View>
    );
  },
}));
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  withTiming: jest.fn((value, _config, callback) => {
    if (callback) {
      if (mockReducedMotion) callback(true);
      else mockCompletions.push(callback);
    }
    return value;
  }),
}));

const source = (id: string) =>
  ({
    id,
    title: id,
    subtitle: "Book",
    sourceType: "epub",
    coverImage: `${id}.jpg`,
  }) as SourceCard;
const image = (id: string) =>
  screen.getByTestId(`cover-${id}`, { includeHiddenElements: true });
const finish = () =>
  act(() => {
    const callbacks = mockCompletions;
    mockCompletions = [];
    callbacks.forEach((callback) => callback(true));
  });
const card = (id: string, open = jest.fn()) => (
  <HomePreviewCard
    source={source(id)}
    imageAuthToken={null}
    onOpenSource={open}
    resolveRenderCoverUri={(uri) => uri ?? null}
  />
);

beforeEach(() => {
  mockScope = "account-a";
  mockReducedMotion = false;
  mockCompletions = [];
  jest.clearAllMocks();
});

it("starts the Android PDF engine once at idle, only for usable PDF cards", () => {
  const globals = globalThis as typeof globalThis & { __DEV__: boolean };
  const { requestIdleCallback, cancelIdleCallback } = globals;
  const prepare = jest.fn();
  const scheduled = new Map<number, IdleRequestCallback>();
  const pdf = (id: string, isProblem = false) => (
    <HomePreviewCard
      source={{ ...source(id), sourceType: "pdf", isProblem }}
      imageAuthToken={null}
      onOpenSource={jest.fn()}
      resolveRenderCoverUri={(uri) => uri ?? null}
    />
  );
  jest.replaceProperty(globals, "__DEV__", false);
  jest.replaceProperty(Platform, "OS", "android");
  NativeModules.NoQuitLingoPdfEngine = { prepare };
  globals.requestIdleCallback = (callback) => {
    const id = scheduled.size + 1;
    scheduled.set(id, callback);
    return id;
  };
  globals.cancelIdleCallback = (id) => scheduled.delete(id);
  try {
    const view = render(
      <>
        {card("book")}
        {pdf("unavailable", true)}
      </>,
    );
    expect(scheduled.size).toBe(0);
    view.unmount();
    const ready = render(
      <>
        {pdf("first")}
        {pdf("second")}
      </>,
    );
    expect(prepare).not.toHaveBeenCalled();
    scheduled.forEach((run) =>
      run({ didTimeout: false, timeRemaining: () => 10 }),
    );
    expect(prepare).toHaveBeenCalledTimes(1);
    ready.unmount();
  } finally {
    globals.requestIdleCallback = requestIdleCallback;
    globals.cancelIdleCallback = cancelIdleCallback;
    delete NativeModules.NoQuitLingoPdfEngine;
    jest.restoreAllMocks();
  }
});

it("omits type badges in single-type collections and keeps book formats", () => {
  const previews: Array<
    [SourceCard["sourceType"], SourceCard["collectionId"]]
  > = [
    ["podcast", "podcast"],
    ["comic", "visual-reading"],
    ["epub", "reading"],
    ["pdf", "reading"],
    ["audiobook", "audiobook"],
  ];
  render(
    <>
      {previews.map(([sourceType, collectionId]) => (
        <HomePreviewCard
          key={sourceType}
          source={{ ...source(sourceType), sourceType, collectionId }}
          imageAuthToken={null}
          onOpenSource={jest.fn()}
          resolveRenderCoverUri={(uri) => uri ?? null}
        />
      ))}
    </>,
  );
  expect(screen.queryByText("PODCAST")).toBeNull();
  expect(screen.queryByText("COMIC")).toBeNull();
  expect(screen.getByText("EPUB")).toBeVisible();
  expect(screen.getByText("PDF")).toBeVisible();
  expect(screen.queryByText("AUDIOBOOK")).toBeNull();
});

it("moves the comic file format from the subtitle to the cover badge", () => {
  render(
    <HomePreviewCard
      source={{
        ...source("Panels"),
        sourceType: "comic",
        collectionId: "visual-reading",
        subtitle: "CBR",
      }}
      imageAuthToken={null}
      onOpenSource={jest.fn()}
      resolveRenderCoverUri={(uri) => uri ?? null}
    />,
  );
  expect(within(image("Panels")).getByText("CBR")).toBeVisible();
  expect(screen.getAllByText("CBR")).toHaveLength(1);
  expect(screen.getByText("Panels")).toBeVisible();
});

it("shows item authors and omits a generic podcast subtitle", () => {
  render(
    <>
      <HomePreviewCard
        source={{
          ...source("Channel"),
          sourceType: "podcast",
          collectionId: "podcast",
          subtitle: "Podcast channel",
        }}
        imageAuthToken={null}
        onOpenSource={jest.fn()}
        resolveRenderCoverUri={(uri) => uri ?? null}
      />
      <HomePreviewCard
        source={{
          ...source("Authored channel"),
          sourceType: "podcast",
          collectionId: "podcast",
          subtitle: "BBC",
        }}
        imageAuthToken={null}
        onOpenSource={jest.fn()}
        resolveRenderCoverUri={(uri) => uri ?? null}
      />
      <HomePreviewCard
        source={{
          ...source("Book"),
          collectionId: "reading",
          subtitle: "Book Author",
        }}
        imageAuthToken={null}
        onOpenSource={jest.fn()}
        resolveRenderCoverUri={(uri) => uri ?? null}
      />
      <HomePreviewCard
        source={{
          ...source("Audiobook"),
          sourceType: "audiobook",
          collectionId: "audiobook",
          subtitle: "Audiobook Author",
        }}
        imageAuthToken={null}
        onOpenSource={jest.fn()}
        resolveRenderCoverUri={(uri) => uri ?? null}
      />
    </>,
  );
  expect(screen.queryByText("Podcast channel")).toBeNull();
  expect(screen.getByText("BBC")).toBeVisible();
  expect(screen.getByText("Book Author")).toBeVisible();
  expect(screen.getByText("Audiobook Author")).toBeVisible();
});

it("waits for image display, fades both cards, and promotes the same mounted image and action", () => {
  const open = jest.fn();
  const { rerender } = render(card("old", open));
  expect(withTiming).not.toHaveBeenCalled();
  rerender(card("new", open));
  fireEvent.press(screen.getByRole("button", { name: "Open old" }));
  expect(open.mock.calls[0][0].id).toBe("old");
  expect(screen.queryByRole("button", { name: "Open new" })).toBeNull();
  const incoming = image("new");
  fireEvent(incoming, "display");
  expect(image("old")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open old" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Open new" })).toBeNull();
  expect(withTiming).toHaveBeenCalledWith(
    1,
    { duration: 240, reduceMotion: ReduceMotion.System },
    expect.any(Function),
  );
  expect(withTiming).toHaveBeenCalledWith(
    0,
    { duration: 240, reduceMotion: ReduceMotion.System },
    expect.any(Function),
  );
  fireEvent.press(screen.getByRole("button", { name: "Open old" }));
  expect(open).toHaveBeenCalledTimes(1);
  finish();
  expect(
    screen.queryByTestId("cover-old", { includeHiddenElements: true }),
  ).toBeNull();
  expect(image("new")).toBe(incoming);
  fireEvent.press(screen.getByRole("button", { name: "Open new" }));
  expect(open.mock.calls[1][0].id).toBe("new");
});

it("settles a ready replacement without a timed fade under reduced motion", () => {
  mockReducedMotion = true;
  const { rerender } = render(card("old"));
  rerender(card("new"));
  expect(screen.getByRole("button", { name: "Open old" })).toBeEnabled();
  fireEvent(image("new"), "display");
  expect(
    screen.queryByTestId("cover-old", { includeHiddenElements: true }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Open new" })).toBeEnabled();
});

it("keeps the old card usable when the pending image fails", () => {
  const { rerender } = render(card("old"));
  rerender(card("failed"));
  fireEvent(image("failed"), "error");
  expect(withTiming).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Open old" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Open failed" })).toBeNull();
});

it("drops superseded loads and stages only the latest request after a running fade", () => {
  const { rerender } = render(card("old"));
  rerender(card("abandoned"));
  const abandonedReady = image("abandoned").props.onDisplay;
  rerender(card("fading"));
  act(() => abandonedReady());
  expect(withTiming).not.toHaveBeenCalled();
  fireEvent(image("fading"), "display");
  rerender(card("skipped"));
  rerender(card("latest"));
  expect(
    screen.queryByTestId("cover-latest", { includeHiddenElements: true }),
  ).toBeNull();
  expect(
    screen.queryByTestId("cover-skipped", { includeHiddenElements: true }),
  ).toBeNull();
  finish();
  expect(screen.getByRole("button", { name: "Open fading" })).toBeEnabled();
  fireEvent(image("latest"), "display");
  finish();
  expect(screen.getByRole("button", { name: "Open latest" })).toBeEnabled();
});

it("can fade back to the outgoing card without waiting for another display event", () => {
  const { rerender } = render(card("old"));
  const outgoing = image("old");
  fireEvent(outgoing, "display");
  rerender(card("new"));
  fireEvent(image("new"), "display");
  rerender(card("old"));
  finish();
  expect(mockCompletions).toHaveLength(2);
  finish();
  expect(image("old")).toBe(outgoing);
  expect(screen.getByRole("button", { name: "Open old" })).toBeEnabled();
  expect(
    screen.queryByTestId("cover-new", { includeHiddenElements: true }),
  ).toBeNull();
});

it("retires both old-account layers and ignores their late completion", () => {
  const { rerender } = render(card("old"));
  rerender(card("fading"));
  fireEvent(image("fading"), "display");
  mockScope = "account-b";
  rerender(card("new-account"));
  finish();
  expect(
    screen.queryByTestId("cover-old", { includeHiddenElements: true }),
  ).toBeNull();
  expect(
    screen.queryByTestId("cover-fading", { includeHiddenElements: true }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Open new-account" }),
  ).toBeEnabled();
});

it("ignores interrupted native animation callbacks", () => {
  const { rerender, unmount } = render(card("old"));
  rerender(card("new"));
  fireEvent(image("new"), "display");
  act(() => mockCompletions.forEach((callback) => callback(false)));
  expect(image("old")).toBeTruthy();
  unmount();
  finish();
});
