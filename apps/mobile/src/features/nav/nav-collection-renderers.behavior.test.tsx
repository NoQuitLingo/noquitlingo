import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../test/renderWithProviders";
import NavScreen from "./screens/NavScreen";
import { HomeCollectionRail } from "./components/HomeCollectionRail";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  showNativeNotice: vi.fn(),
  refetch: vi.fn(),
  refetchQueries: vi.fn(),
  startAudiobookListening: vi.fn(),
  playMobileHaptic: vi.fn(),
  admission: { scope: "account-a" as string | null, epoch: 1 },
  homeDataMissing: false,
  focused: true,
  warmSavedTabs: vi.fn(),
}));

vi.mock("react-native", async () => {
  const ReactModule = await import("react");
  const { createReactNativeMock } =
    await import("../../test/reactNativeTestingMocks");
  return {
    ...createReactNativeMock(ReactModule),
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});

vi.mock("react-native-safe-area-context", async () => {
  const ReactModule = await import("react");
  const { createSafeAreaContextMock } =
    await import("../../test/reactNativeTestingMocks");
  return createSafeAreaContextMock(ReactModule);
});

vi.mock("expo-router", async () => {
  const ReactModule = await import("react");
  return {
    useFocusEffect: (effect: () => void | (() => void)) =>
      ReactModule.useEffect(effect, [effect]),
    useRouter: () => ({ push: mocks.push }),
    useIsFocused: () => mocks.focused,
    usePathname: () => (mocks.focused ? "/nav" : "/settings"),
  };
});

vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ refetchQueries: mocks.refetchQueries }),
}));

vi.mock("@lumoralingo/shared", async (original) => ({
  ...(await original<typeof import("@lumoralingo/shared")>()),
  useNavigationReadModel: () => ({
    data: {
      continued: {
        value: mocks.homeDataMissing ? undefined : { items: [] },
        error: null,
        isLoading: mocks.homeDataMissing,
        isRefreshing: false,
      },
      summary: {
        value: mocks.homeDataMissing ? undefined : sourceSummary,
        error: null,
        isLoading: mocks.homeDataMissing,
        isRefreshing: false,
      },
    },
    actions: {
      refresh: mocks.refetch,
      revalidate: mocks.refetch,
      refreshContinue: mocks.refetch,
      refreshSummary: mocks.refetch,
    },
  }),
}));

// Navigation behavior supplies display-only data, not the durable Stats owner.
vi.mock("./SavedTabQueriesWarmup", () => ({
  SavedTabQueriesWarmup: (props: { secondaryReady: boolean }) => {
    mocks.warmSavedTabs(props);
    return null;
  },
}));
vi.mock("../audiobook/startAudiobookListening", () => ({
  startAudiobookListening: mocks.startAudiobookListening,
}));
vi.mock("../../services/AudiobookPlaybackService", () => ({
  audiobookPlaybackService: {
    getSnapshot: () => ({ activeBookId: null, playbackRate: 1 }),
    resume: vi.fn(),
  },
}));
vi.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: mocks.showNativeNotice,
}));
vi.mock("../../lib/mobileHaptics", () => ({
  playMobileHaptic: mocks.playMobileHaptic,
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({
    getAdmission: () => mocks.admission,
    subscribe: () => () => undefined,
  }),
}));
vi.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "account-a",
}));
vi.mock("../../utils/analyticsTracker", () => ({
  trackEvent: vi.fn(),
  trackScreenView: vi.fn(),
}));
vi.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: vi.fn(),
  getMobileActionFailureFeedback: () => ({
    messageDescriptor: { id: "navigation:dashboard.errors.sourcesMessage" },
  }),
}));
vi.mock("../../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://backend.test",
}));
vi.mock("./useRefreshDashboardOnFocus", () => ({
  useRefreshDashboardOnFocus: vi.fn(),
}));
vi.mock("./components/NavCoverAuthBoundary", () => ({
  NavCoverAuthBoundary: ({ children }: { children: React.ReactNode }) =>
    children,
}));
vi.mock("../../components/nav/MobileNavBackdrop", () => ({
  MobileNavBackdrop: () => null,
}));
vi.mock("../../components/nav/NavCards", async () => {
  const { View } = await import("react-native");
  return {
    NoHistoryTaskHero: () => <View testID="no-history-hero" />,
  };
});
vi.mock("./components/NavHomeSkeleton", () => ({
  NavHomeLoadingSkeleton: () => null,
  NavHomeCollectionLoadingSkeleton: () => null,
}));
vi.mock("./stackedContinueCard", () => ({
  ContinueCardCopyMobile: () => null,
  getContinueCardSlotWidth: (_item: unknown, width: number) => width,
  StackedContinueCardMobile: () => null,
}));
vi.mock("./components/HomeCollectionRail", async () => {
  const { TouchableOpacity, View } = await import("react-native");
  return {
    HomeCollectionRail: vi.fn(
      ({
        onOpenSource,
        sources,
      }: {
        onOpenSource: (source: { id: string }) => void;
        sources: Array<{ id: string }>;
      }) => (
        <View>
          {sources.map((source) => (
            <TouchableOpacity
              key={source.id}
              testID={`home-preview-${source.id}`}
              onPress={() => onOpenSource(source)}
            />
          ))}
        </View>
      ),
    ),
  };
});
vi.mock("./components/HomeSetupGuide", () => ({ HomeSetupGuide: () => null }));
vi.mock("../ai-consent/AiConsentScreen", () => ({
  AiConsentScreen: () => null,
}));
vi.mock("../ai-consent/useAiConsent", () => ({
  useAiConsent: () => ({ data: null }),
}));
vi.mock("lucide-react-native", () => ({
  ArrowLeft: () => null,
  ArrowRight: () => null,
  BookOpen: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
  Download: () => null,
  RefreshCw: () => null,
  FileText: () => null,
  Headphones: () => null,
  ListMusic: () => null,
  Radio: () => null,
  Search: () => null,
  Settings: () => null,
  Subtitles: () => null,
  Target: () => null,
}));

const sourceSummary = {
  schema_version: "1.0",
  collections: {
    reading: {
      count: 2,
      previews: [
        {
          id: "epub:book-one",
          source_type: "epub",
          item_id: "book-one",
          title: "Book One",
        },
        {
          id: "pdf:reference:0",
          source_type: "pdf",
          item_id: "reference",
          title: "Reference",
        },
      ],
    },
    audiobook: {
      count: 1,
      previews: [
        {
          id: "audiobook:alice",
          source_type: "audiobook",
          item_id: "alice",
          title: "Alice",
        },
      ],
    },
    podcast: {
      count: 1,
      previews: [
        {
          id: "podcast:feed:7",
          source_type: "podcast",
          item_id: "7",
          title: "Daily English",
        },
      ],
    },
    "visual-reading": {
      count: 1,
      previews: [
        {
          id: "comic:panels",
          source_type: "comic",
          item_id: "panels",
          title: "Panels",
        },
      ],
    },
  },
};

import { useSettingsStore } from "@lumoralingo/store";
vi.mock("@lumoralingo/shared/client-policy", () => ({
  useBetaOptInAvailable: () => true,
}));

describe("mobile Home Library routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.focused = true;
    mocks.startAudiobookListening.mockReset().mockResolvedValue(true);
    mocks.homeDataMissing = false;
    mocks.admission = { scope: "account-a", epoch: 1 };
    vi.spyOn(useSettingsStore.persist, "hasHydrated").mockReturnValue(true);
    useSettingsStore.setState({ betaFeaturesEnabled: true });
  });

  it("admits Library warming before Home data but retires it with the account", () => {
    mocks.homeDataMissing = true;
    const view = renderWithProviders(<NavScreen />);
    expect(mocks.warmSavedTabs).toHaveBeenCalledWith({ secondaryReady: false });
    mocks.warmSavedTabs.mockClear();
    mocks.admission = { scope: null, epoch: 2 };
    view.rerender(<NavScreen />);
    expect(mocks.warmSavedTabs).not.toHaveBeenCalled();
  });

  it("keeps scoped saved-query warm-up live without rendering hidden Home cards", () => {
    mocks.focused = false;
    const view = renderWithProviders(<NavScreen />);
    expect(mocks.warmSavedTabs).toHaveBeenCalledTimes(1);
    expect(HomeCollectionRail).not.toHaveBeenCalled();

    mocks.admission = { scope: "account-b", epoch: 2 };
    view.rerender(<NavScreen />);
    expect(mocks.warmSavedTabs).toHaveBeenCalledTimes(2);
    expect(HomeCollectionRail).not.toHaveBeenCalled();
  });

  async function renderHome() {
    renderWithProviders(<NavScreen />);
    await act(async () => {});
  }

  it.each([
    ["reading", "/(tabs)/library"],
    ["audiobook", "/(tabs)/library?category=audiobooks"],
    ["podcast", "/podcast"],
    ["visual-reading", "/(tabs)/library?category=comics"],
  ] as const)(
    "opens the %s hub with one haptic per header tap or committed rail pull",
    async (id, path) => {
      const expectHubEntry = () => {
        const href = mocks.push.mock.lastCall?.[0];
        if (id === "podcast") {
          expect(href).toBe(path);
          return null;
        }
        const url = new URL(href, "https://app.test");
        const entry = url.searchParams.get("libraryEntry");
        expect(entry).toMatch(/^\d+$/);
        url.searchParams.delete("libraryEntry");
        expect(url.pathname + url.search).toBe(path);
        return entry;
      };
      await renderHome();
      expect(mocks.playMobileHaptic).not.toHaveBeenCalled();
      fireEvent.press(
        screen.getByTestId(`mobile-home-collection-header-${id}`),
      );
      expect(mocks.push).toHaveBeenCalledTimes(1);
      const headerEntry = expectHubEntry();
      expect(mocks.playMobileHaptic).toHaveBeenCalledExactlyOnceWith(
        "selection",
      );

      // The native rail dispatches this callback only after a committed edge pull.
      const railProps = vi
        .mocked(HomeCollectionRail)
        .mock.calls.find(([props]) => props.collectionId === id)?.[0];
      expect(railProps).toBeDefined();
      mocks.push.mockClear();
      mocks.playMobileHaptic.mockClear();
      act(() => railProps!.onEnterCollection(id));
      expect(mocks.push).toHaveBeenCalledTimes(1);
      const railEntry = expectHubEntry();
      if (headerEntry !== null) expect(railEntry).not.toBe(headerEntry);
      expect(mocks.playMobileHaptic).toHaveBeenCalledExactlyOnceWith(
        "selection",
      );
    },
  );

  it.each([
    ["epub:book-one", "/reading?book_id=book-one"],
    ["pdf:reference:0", "/pdf/reference"],
    ["podcast:feed:7", "/podcast/7"],
    ["comic:panels", "/comic/panels"],
  ] as const)("opens preview %s at %s", async (id, path) => {
    await renderHome();
    fireEvent.press(screen.getByTestId(`home-preview-${id}`));
    expect(mocks.push).toHaveBeenLastCalledWith(path);
  });

  it("filters Comics from populated cached Home data while retaining PDF", async () => {
    useSettingsStore.setState({ betaFeaturesEnabled: false });
    await renderHome();
    expect(
      screen.queryByTestId("mobile-home-collection-header-visual-reading"),
    ).toBeNull();
    expect(screen.queryByTestId("home-preview-comic:panels")).toBeNull();
    fireEvent.press(screen.getByTestId("home-preview-pdf:reference:0"));
    expect(mocks.push).toHaveBeenLastCalledWith("/pdf/reference");
  });

  it("starts playback directly from the audiobook cover and opens Now Playing once", async () => {
    let finishStarting!: (started: boolean) => void;
    mocks.startAudiobookListening.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        finishStarting = resolve;
      }),
    );
    await renderHome();

    const cover = screen.getByTestId("home-preview-audiobook:alice");
    fireEvent.press(cover);
    fireEvent.press(cover);

    expect(mocks.startAudiobookListening).toHaveBeenCalledExactlyOnceWith({
      bookId: "alice",
      playbackRate: 1,
      isCurrent: expect.any(Function),
    });
    expect(mocks.push).not.toHaveBeenCalled();

    await act(async () => finishStarting(true));
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith(
      "/audiobook/listen/alice",
    );
  });

  it("lets the user tap the audiobook cover again after a playback error", async () => {
    mocks.startAudiobookListening.mockRejectedValueOnce(new Error("offline"));
    await renderHome();
    const cover = screen.getByTestId("home-preview-audiobook:alice");

    await act(async () => fireEvent.press(cover));
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.showNativeNotice).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "warning" }),
    );

    await act(async () => fireEvent.press(cover));
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith(
      "/audiobook/listen/alice",
    );
  });
});
