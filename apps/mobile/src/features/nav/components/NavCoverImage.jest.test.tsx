import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { authService } from "@lumoralingo/api";
import { NavCoverAuthBoundary } from "./NavCoverAuthBoundary";
import { ScreenContentActivityContext } from "../../../navigation/ScreenContentActivityContext";
import { CoverCard } from "../../../components/nav/NavCards";

let mockScope: string | null = "account-a";
let mockEpoch = 0;
let mockListener: ((token: string | null) => void) | undefined;
const mockBodyRender = jest.fn();
jest.mock("expo-router", () => ({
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
  CachedCoverImage: ({ source }: { source: unknown }) => {
    const { Text } = require("react-native");
    return <Text testID="cover-source">{JSON.stringify(source)}</Text>;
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
  jest.mocked(authService.getAccessToken).mockResolvedValue("initial");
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

it("retires the image owner while its retained screen is inactive, then restores it", async () => {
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
  view.rerender(tree(false));
  expect(screen.queryByTestId("cover-source")).toBeNull();
  await act(async () => {
    mockListener?.("renewed-while-hidden");
  });
  view.rerender(tree(true));
  expect(source()).toEqual({
    uri,
    headers: { Authorization: "Bearer renewed-while-hidden" },
  });
});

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
