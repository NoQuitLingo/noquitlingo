import React from "react";
import { Platform } from "react-native";
import { act, render, screen } from "@testing-library/react-native";
import { authService } from "@lumoralingo/api";
import { NavCoverAuthBoundary } from "./NavCoverAuthBoundary";
import { ScreenContentActivityContext } from "../../../navigation/ScreenContentActivityContext";
import { FocusedScreenContent } from "../../../navigation/FocusedScreenContent";
import { CoverCard } from "../../../components/nav/NavCards";

let mockScope: string | null = "account-a";
let mockEpoch = 0;
let mockFocused = true;
let mockPath = "/nav";
const originalPlatform = Platform.OS;
let mockListener: ((token: string | null) => void) | undefined;
const mockBodyRender = jest.fn();
jest.mock("expo-router", () => ({
  useIsFocused: () => mockFocused,
  usePathname: () => mockPath,
  useFocusEffect: (effect: () => void | (() => void)) =>
    require("react").useEffect(effect, [effect]),
}));
jest.mock("../../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => mockScope,
}));
jest.mock("@lumoralingo/api", () => ({
  authService: {
    getAccessToken: jest.fn(),
    isTokenExpired: jest.fn().mockResolvedValue(false),
    captureRuntimeGuard: () => {
      const epoch = mockEpoch;
      return () => epoch === mockEpoch;
    },
    subscribeAccessToken: (listener: typeof mockListener) => {
      mockListener = listener;
      return () => {
        mockListener = undefined;
      };
    },
  },
}));
jest.mock("../../../utils/navHelpers", () => ({
  isProtectedAssetUrl: (uri: string) =>
    uri.startsWith("https://backend.test/api/"),
  withTone: () => ({ base: "black", orb: "white" }),
}));
jest.mock("../../../components/CachedCoverImage", () => ({
  CachedCoverImage: ({
    source,
    cacheOnly,
  }: {
    source: unknown;
    cacheOnly?: boolean;
  }) => {
    const { Text } = require("react-native");
    return (
      <Text
        testID="cover-source"
        accessibilityHint={cacheOnly ? "cache-only" : "live"}
      >
        {JSON.stringify(source)}
      </Text>
    );
  },
}));

const uri = "https://backend.test/api/content/asset?path=cover";
function Body({ image = uri }: { image?: string }) {
  mockBodyRender();
  return (
    <CoverCard
      title="Book"
      subtitle="Chapter"
      coverGlyph="B"
      coverImage={image}
      toneIndex={0}
      typeLabel="EPUB"
    />
  );
}
const source = () =>
  JSON.parse(screen.getByTestId("cover-source").props.children);
beforeEach(() => {
  jest.clearAllMocks();
  mockScope = "account-a";
  mockEpoch = 0;
  mockFocused = true;
  mockPath = "/nav";
  Object.defineProperty(Platform, "OS", {
    configurable: true,
    value: "android",
  });
  jest.mocked(authService.getAccessToken).mockResolvedValue("initial");
});
afterEach(() => {
  jest.useRealTimers();
  Object.defineProperty(Platform, "OS", {
    configurable: true,
    value: originalPlatform,
  });
});

it("updates only the image leaf, keeping the URL and dashboard body stable", async () => {
  render(
    <NavCoverAuthBoundary>
      <Body />
    </NavCoverAuthBoundary>,
  );
  await act(async () => {});
  expect(source()).toEqual({
    uri,
    headers: { Authorization: "Bearer initial" },
  });
  mockBodyRender.mockClear();
  await act(async () => {
    mockListener?.("renewed");
  });
  expect(source()).toEqual({
    uri,
    headers: { Authorization: "Bearer renewed" },
  });
  expect(mockBodyRender).not.toHaveBeenCalled();
  await act(async () => {
    mockListener?.(null);
  });
  expect(source()).toEqual({ uri });
});

it("pauses hidden image reads without recreating the retained cover", async () => {
  const tree = (active: boolean) => (
    <ScreenContentActivityContext.Provider value={active}>
      <NavCoverAuthBoundary>
        <Body />
      </NavCoverAuthBoundary>
    </ScreenContentActivityContext.Provider>
  );
  const view = render(tree(true));
  await act(async () => {});
  expect(source().uri).toBe(uri);
  const cover = screen.getByTestId("cover-source");
  view.rerender(tree(false));
  expect(screen.getByTestId("cover-source")).toBe(cover);
  expect(cover.props.accessibilityHint).toBe("cache-only");
  await act(async () => {
    mockListener?.("renewed-while-hidden");
  });
  view.rerender(tree(true));
  expect(screen.getByTestId("cover-source")).toBe(cover);
  expect(cover.props.accessibilityHint).toBe("live");
  expect(source()).toEqual({
    uri,
    headers: { Authorization: "Bearer renewed-while-hidden" },
  });
});

it.each(
  (["android", "ios"] as const).flatMap((os) =>
    ["/library", "/podcast", "/", "/stats"].map((destination) => ({
      os,
      destination,
    })),
  ),
)(
  "keeps the $os Home cover mounted across a tab switch to $destination and back",
  async ({ os, destination }) => {
    jest.useFakeTimers();
    Object.defineProperty(Platform, "OS", { configurable: true, value: os });
    const tree = () => (
      <NavCoverAuthBoundary>
        <FocusedScreenContent>
          <Body />
        </FocusedScreenContent>
      </NavCoverAuthBoundary>
    );
    const view = render(tree());
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    const cover = screen.getByTestId("cover-source");
    mockFocused = false;
    view.rerender(tree());
    mockPath = destination;
    view.rerender(tree());
    expect(screen.getByTestId("cover-source")).toBe(cover);
    expect(cover.props.accessibilityHint).toBe("cache-only");
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    // Android's freeze hides native views; it must retain the same image owner.
    expect(
      screen.getByTestId("cover-source", { includeHiddenElements: true }),
    ).toBe(cover);
    await act(async () => {
      mockListener?.("renewed-while-hidden");
    });
    mockFocused = true;
    mockPath = "/nav";
    view.rerender(tree());
    expect(screen.getByTestId("cover-source")).toBe(cover);
    expect(cover.props.accessibilityHint).toBe("live");
    expect(source()).toEqual({
      uri,
      headers: { Authorization: "Bearer renewed-while-hidden" },
    });
  },
);

it("does not send backend credentials to publisher artwork", async () => {
  render(
    <NavCoverAuthBoundary>
      <Body image="https://publisher.test/art.jpg" />
    </NavCoverAuthBoundary>,
  );
  await act(async () => {});
  expect(source()).toEqual({ uri: "https://publisher.test/art.jpg" });
});

it("rejects an older token read after a newer token notification", async () => {
  let resolve!: (token: string) => void;
  jest.mocked(authService.getAccessToken).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  render(
    <NavCoverAuthBoundary>
      <Body />
    </NavCoverAuthBoundary>,
  );
  await act(async () => {
    mockListener?.("newest");
    resolve("obsolete");
  });
  expect(source().headers.Authorization).toBe("Bearer newest");
});

it("withdraws fallback credentials on scope retirement and rejects late A-to-B-to-A reads", async () => {
  let resolve!: (token: string) => void;
  jest.mocked(authService.getAccessToken).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const tree = () => (
    <NavCoverAuthBoundary>
      <Body />
    </NavCoverAuthBoundary>
  );
  const view = render(tree());
  const oldListener = mockListener;
  mockEpoch += 1;
  mockScope = null;
  view.rerender(tree());
  expect(source()).toEqual({ uri });
  await act(async () => {
    oldListener?.("foreign");
  });
  expect(source()).toEqual({ uri });
  mockEpoch += 1;
  mockScope = "account-a";
  jest.mocked(authService.getAccessToken).mockResolvedValue("new-runtime");
  view.rerender(tree());
  await act(async () => {
    resolve("old-runtime");
  });
  expect(source().headers.Authorization).toBe("Bearer new-runtime");
});
