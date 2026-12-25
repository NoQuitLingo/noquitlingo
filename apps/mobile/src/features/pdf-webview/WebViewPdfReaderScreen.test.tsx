import React, { forwardRef, useImperativeHandle } from "react";
import { View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanupAsync,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { authService } from "@noquitlingo/api";
import { useAuthStore } from "@noquitlingo/store";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
  createCacheKey,
  MediaReadCache,
  CLIENT_CACHE_LIMITS,
  type MediaResource,
} from "@noquitlingo/shared/client-cache";
import {
  wrapPdfReaderMessage,
  unwrapPdfReaderMessage,
  subscribeContentProgressChanged,
  pageProgressKey,
  type PdfReaderSession,
} from "@noquitlingo/shared";
import { renderWithProviders } from "../../test/renderWithProviders";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import { WebViewPdfReaderScreen } from "./WebViewPdfReaderScreen";
import { mobilePageProgressStore } from "../../lib/mobilePageProgress";
import { startMobileQueryLifecycle } from "../../lib/queryLifecycle";

const mocks = vi.hoisted(() => ({
  props: null as any,
  readReader: vi.fn(
    async () => '<div id="root" data-pdf-host="__PDF_HOST__"></div>',
  ),
  inject: vi.fn(),
  stopLoading: vi.fn(),
  stopTts: vi.fn(),
  openLookup: vi.fn(),
  back: vi.fn(),
  canGoBack: vi.fn(() => true),
  replace: vi.fn(),
  alert: vi.fn(),
  serial: 0,
  imageResource: vi.fn(async (): Promise<MediaResource | null> => null),
  readFile: vi.fn<() => Promise<string>>(),
  network: vi.fn(),
}));
vi.mock("expo-network", () => ({
  NetworkStateType: { WIFI: "WIFI" },
  getNetworkStateAsync: async () => ({ isConnected: true, type: "UNKNOWN" }),
  addNetworkStateListener: mocks.network,
}));
vi.mock("expo-file-system/legacy", () => ({
  EncodingType: { Base64: "base64" },
  readAsStringAsync: mocks.readFile,
}));
vi.mock("react-native-webview", () => ({
  WebView: forwardRef((props: any, ref) => {
    mocks.props = props;
    useImperativeHandle(ref, () => ({
      injectJavaScript: mocks.inject,
      stopLoading: mocks.stopLoading,
    }));
    return <View testID="native-pdf-webview" />;
  }),
}));
vi.mock("./bundledPdfReader", () => ({
  readBundledPdfReader: mocks.readReader,
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => `native-pdf-test-session-${++mocks.serial}`,
}));
vi.mock("expo-router", () => ({
  useRouter: () => ({
    back: mocks.back,
    canGoBack: mocks.canGoBack,
    replace: mocks.replace,
  }),
  useIsFocused: () => true,
}));
vi.mock("../../utils/ttsAudio", () => ({
  TtsPlaybackSession: class {
    stop = mocks.stopTts;
    play = vi.fn();
  },
}));
vi.mock("../../currentActivity/useFocusedActivitySource", () => ({
  useFocusedActivitySource: vi.fn(),
}));
vi.mock("../../components/DictionaryModal", () => ({
  DictionaryModal: () => null,
}));
vi.mock("../../components/ui/nativeDialog", () => ({
  showNativeAlert: mocks.alert,
}));
vi.mock("../../hooks/useWordExplainer", () => ({
  useWordExplainer: () => ({
    selectedWord: null,
    currentSentenceContext: "",
    openLookup: mocks.openLookup,
    closeInspector: vi.fn(),
    recordLookupInteraction: vi.fn(),
  }),
}));
vi.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: vi.fn(),
  getMobileActionFailureFeedback: (_error: unknown, fallback: unknown) =>
    fallback,
}));
vi.mock("../../lib/mobileImageResource", () => ({
  createMobileImageResource: mocks.imageResource,
}));
let cache: ClientReadCache;
let images: MediaReadCache;
let storage: ReturnType<typeof createMemoryCacheStorage>;
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => cache,
  getMobilePageImageCache: () => images,
  openMobileCacheStorage: async () => storage,
  subscribeMobileCacheStorage: () => () => {},
}));
const baseUrl = "https://native.test";
const scope = createCacheScope(baseUrl, "account-a");
let credentials: Map<string, string>;
let localFixture: MobileLocalFixture | undefined;
function bootstrap(props = mocks.props): {
  session: PdfReaderSession;
  accessToken: string | null;
} {
  return JSON.parse(
    /window\.__noQuitLingoNativePdfBootstrap = (.*);/.exec(
      props.injectedJavaScript,
    )![1],
  );
}
function readerReplies(owner: PdfReaderSession) {
  return mocks.inject.mock.calls.flatMap(([script]) => {
    const literal = /data: (".*") }/.exec(script)?.[1];
    return literal ? [unwrapPdfReaderMessage(JSON.parse(literal), owner)] : [];
  });
}
function message(
  props: any,
  payload: unknown,
  owner = bootstrap(props).session,
  url = props.source.baseUrl,
) {
  return props.onMessage({
    nativeEvent: { url, data: wrapPdfReaderMessage(owner, payload) },
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.imageResource.mockReset().mockResolvedValue(null);
  mocks.props = null;
  storage = createMemoryCacheStorage();
  cache = new ClientReadCache(storage);
  cache.setScope(scope);
  images = new MediaReadCache({
    read: async () => ({ generation: 0, entry: null, file: null }),
    commit: async () => "rejected",
    revalidate: async () => "rejected",
    invalidate: async () => {},
    usage: async () => ({ entries: 0, bytes: 0 }),
    repair: async () => {},
  });
  images.setScope(scope);
  credentials = new Map([
    ["access_token", "expired-native-token"],
    ["token_expiry", "1"],
  ]);
  authService.setStorage({
    getItem: (key) => credentials.get(key) ?? null,
    setItem: (key, value) => {
      credentials.set(key, value);
    },
    removeItem: (key) => {
      credentials.delete(key);
    },
  });
  authService.setBaseUrl(baseUrl);
  authService.setSessionScope(scope);
  authService.setRetainedLocalAccessEnabled(true);
  useAuthStore.setState({
    user: {
      id: "user-a",
      email: "test@example.test",
      username: "Tester",
      avatar_url: null,
      role: "user",
      is_active: true,
      created_at: "2026-01-01",
    },
    sessionScope: scope,
    retainedLocalAccess: false,
    displayUntil: Date.now() + 60_000,
  });
  vi.spyOn(authService, "refreshAccessToken").mockResolvedValue({});
});
afterEach(async () => {
  await cleanupAsync();
  localFixture?.dispose();
  localFixture = undefined;
  images.dispose();
  cache.dispose();
  authService.setRetainedLocalAccessEnabled(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("native PDF host lifetime", () => {
  it("keeps Back available while loading and exposes the full admitted title", async () => {
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    fireEvent.press(screen.getByLabelText("Back"));
    expect(mocks.back).toHaveBeenCalledTimes(1);
    await screen.findByTestId("native-pdf-webview");
    const title =
      "A long document title with author, edition and publication details";
    await act(async () => {
      message(mocks.props, {
        type: "PDF_READY",
        sourceId: "pdf:book:0",
        title,
        pageCount: 3,
        documentRevision: `sha256:${"a".repeat(64)}`,
      });
    });
    fireEvent.press(screen.getByLabelText(title));
    expect(mocks.alert).toHaveBeenCalledWith({ title: "PDF", message: title });
    expect(screen.getByLabelText("Back")).toBeTruthy();
  });

  async function seedResumePreview() {
    const revision = `sha256:${"a".repeat(64)}`;
    const sourceId = "pdf:book:0";
    const payload = JSON.stringify({
      id: sourceId,
      source_type: "pdf",
      title: "Cached book",
      metadata: {
        document_revision: revision,
        page_count: 3,
        page_refs: [0, 1, 2].map((index) => ({
          index,
          asset_path: `pages/${index}`,
          width: 612,
          height: 792,
        })),
      },
    });
    const key = createCacheKey({
      domain: "visual-content",
      representation: "pdf-manifest-v1",
      id: sourceId,
      parameters: {},
    });
    const now = Date.now();
    await storage.commit(
      {
        schema: 1,
        scope,
        key,
        domain: "visual-content",
        representation: "pdf-manifest-v1",
        payload,
        bytes: payload.length,
        validatedAt: now,
        accessedAt: now,
        retainUntil: now + 60_000,
      },
      0,
      CLIENT_CACHE_LIMITS,
      now,
    );
    vi.spyOn(mobilePageProgressStore, "read").mockResolvedValue(
      JSON.stringify({
        schema: 1,
        scope,
        sourceType: "pdf",
        sourceId,
        revision,
        pageCount: 3,
        pageIndex: 1,
        completed: false,
        pending: false,
        writeId: "saved-page",
        baseVersion: "b".repeat(64),
      }),
    );
    const release = vi.fn();
    const read = vi.spyOn(images, "read").mockResolvedValue({
      file: { uri: "file:owned-preview", bytes: 1000, release },
      source: "disk",
      updatedAt: now,
      refreshFailed: false,
    });
    const fetch = vi.fn();
    mocks.imageResource.mockResolvedValue({ key: "c".repeat(64), fetch });
    return { revision, read, fetch, release, sourceId };
  }

  it("serves an offline page from its native lease and leaves a miss navigable without the preview overlay", async () => {
    const h = await seedResumePreview();
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-resume-preview-loading");
    const props = mocks.props;
    const data = btoa("x".repeat(1000));
    mocks.readFile.mockResolvedValueOnce(data);
    await act(async () => {
      message(props, {
        type: "PDF_READY",
        sourceId: h.sourceId,
        pageCount: 3,
        documentRevision: h.revision,
      });
      message(props, {
        type: "PDF_CACHE_REQUEST",
        requestId: 1,
        operation: "page",
        revision: h.revision,
        pageIndex: 1,
        part: 0,
        expiresAt: Date.now() + 1500,
      });
    });
    await waitFor(() =>
      expect(mocks.inject).toHaveBeenCalledWith(expect.stringContaining(data)),
    );
    expect(mocks.readFile).toHaveBeenCalledWith("file:owned-preview", {
      encoding: "base64",
      position: 0,
      length: 1000,
    });
    await act(async () => {
      message(props, {
        type: "PDF_OFFLINE_PAGE",
        sourceId: h.sourceId,
        readable: false,
      });
    });
    expect(
      screen.queryByTestId("native-pdf-resume-preview-loading"),
    ).toBeNull();
    expect(screen.queryByText("Loading PDF…")).toBeNull();
    expect(screen.getByTestId("native-pdf-webview")).toBeTruthy();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledTimes(2);
  });

  it("keeps the missing page's reader through Wi-Fi recovery and same-owner verification", async () => {
    useAuthStore.setState({ displayUntil: null, retainedLocalAccess: true });
    mocks.network.mockReturnValue({ remove: vi.fn() });
    const stop = startMobileQueryLifecycle();
    try {
      renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
      await screen.findByTestId("native-pdf-webview");
      const props = mocks.props;
      const owner = bootstrap(props).session;
      const { sourceId } = owner;
      await vi.dynamicImportSettled();
      const emit = mocks.network.mock.calls[0][0];
      const handover = () => {
        emit({ isConnected: true, type: "UNKNOWN" });
        emit({ isConnected: true, type: "WIFI" });
      };
      await act(async () => {
        message(props, { type: "PDF_READY", sourceId, pageCount: 3 });
        message(props, { type: "PDF_OFFLINE_PAGE", sourceId, readable: false });
      });
      const connectivity = () =>
        readerReplies(owner).filter(
          (reply) =>
            (reply as { type?: string } | null)?.type === "PDF_CONNECTIVITY",
        );
      handover();
      expect(connectivity()).toEqual([
        { type: "PDF_CONNECTIVITY", online: true },
      ]);
      // The profile can verify before the requested page paints and saves.
      await act(async () => {
        useAuthStore.setState({
          displayUntil: Date.now() + 60_000,
          retainedLocalAccess: false,
        });
      });
      expect(bootstrap().session.id).toBe(owner.id);
      await act(async () => {
        message(props, { type: "PDF_PAGE_RENDERED", sourceId, pageIndex: 1 });
      });
      handover();
      expect(connectivity()).toHaveLength(1);
    } finally {
      stop();
    }
  });

  it("shows an admitted cached page as loading-only until the matching real canvas, not merely READY", async () => {
    const h = await seedResumePreview();
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-resume-preview-loading");
    expect(h.read).toHaveBeenCalledWith(expect.anything(), {
      cacheOnly: true,
      signal: expect.any(AbortSignal),
    });
    expect(h.fetch).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent(
        screen.getByTestId("native-pdf-resume-preview-image"),
        "display",
      );
    });
    expect(
      screen.getByTestId("native-pdf-resume-preview-displayed"),
    ).toBeTruthy();
    await act(async () => {
      message(mocks.props, {
        type: "PDF_READY",
        sourceId: h.sourceId,
        pageCount: 3,
        documentRevision: h.revision,
      });
      message(mocks.props, {
        type: "PAGE_CHANGED",
        sourceId: h.sourceId,
        pageIndex: 1,
      });
      message(mocks.props, {
        type: "PDF_PAGE_RENDERED",
        sourceId: h.sourceId,
        pageIndex: 0,
        documentRevision: h.revision,
      });
    });
    expect(
      screen.getByTestId("native-pdf-resume-preview-displayed"),
    ).toBeTruthy();
    expect(screen.getByText("Loading PDF…")).toBeTruthy();
    await act(async () => {
      message(mocks.props, {
        type: "PDF_PAGE_RENDERED",
        sourceId: h.sourceId,
        pageIndex: 1,
        documentRevision: h.revision,
      });
    });
    expect(
      screen.queryByTestId("native-pdf-resume-preview-displayed"),
    ).toBeNull();
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it.each(["clear", "revision", "legacy-canvas", "error"])(
    "withdraws the optional preview on %s",
    async (kind) => {
      const h = await seedResumePreview();
      renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
      await screen.findByTestId("native-pdf-resume-preview-loading");
      await act(async () => {
        if (kind === "clear") await cache.invalidate(["visual-content"]);
        else if (kind === "revision")
          message(mocks.props, {
            type: "PDF_READY",
            sourceId: h.sourceId,
            pageCount: 3,
            documentRevision: `sha256:${"d".repeat(64)}`,
          });
        else if (kind === "legacy-canvas")
          message(mocks.props, {
            type: "PDF_PAGE_RENDERED",
            sourceId: h.sourceId,
            pageIndex: 1,
          });
        else
          message(mocks.props, {
            type: "PDF_ERROR",
            sourceId: h.sourceId,
            code: "access_denied",
            status: 403,
            operation: "document",
          });
      });
      expect(
        screen.queryByTestId("native-pdf-resume-preview-loading"),
      ).toBeNull();
      expect(h.release).toHaveBeenCalledTimes(1);
      expect(h.fetch).not.toHaveBeenCalled();
    },
  );
  it.each(["origin", "origin-slash", "reader-url"])(
    "keeps loading until a session-bound canvas follows READY from the %s message URL",
    async (kind) => {
      renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
      await screen.findByTestId("native-pdf-webview");
      const props = mocks.props;
      const owner = bootstrap(props).session;
      const origin = new URL(props.source.baseUrl).origin;
      const url =
        kind === "reader-url"
          ? props.source.baseUrl
          : kind === "origin-slash"
            ? `${origin}/`
            : origin;
      const ready = {
        type: "PDF_READY",
        sourceId: owner.sourceId,
        pageCount: 387,
      };
      const rejected = [
        { owner, url: "https://unrelated.test" },
        { owner, url: "https://unrelated.test/mobile-pdf/book" },
        { owner, url: `${origin}/mobile-pdf/other` },
        { owner: { ...owner, id: "another-reader-session" }, url },
        { owner: { ...owner, scope: "another-account" }, url },
        { owner: { ...owner, sourceId: "pdf:other:0" }, url },
      ];
      for (const candidate of rejected) {
        await act(async () => {
          message(props, ready, candidate.owner, candidate.url);
        });
        expect(screen.getByText("Loading PDF…")).toBeTruthy();
      }
      await act(async () => {
        message(props, { ...ready, sourceId: "pdf:other:0" }, owner, url);
      });
      expect(screen.getByText("Loading PDF…")).toBeTruthy();
      await act(async () => {
        message(props, ready, owner, url);
      });
      expect(screen.getByText("Loading PDF…")).toBeTruthy();
      const rendered = {
        type: "PDF_PAGE_RENDERED",
        sourceId: owner.sourceId,
        pageIndex: 0,
      };
      await act(async () => {
        message(
          props,
          rendered,
          { ...owner, id: "another-reader-session" },
          url,
        );
      });
      expect(screen.getByText("Loading PDF…")).toBeTruthy();
      await act(async () => {
        message(props, rendered, owner, url);
      });
      expect(screen.queryByText("Loading PDF…")).toBeNull();
    },
  );

  it("keeps navigation restricted to the full reader URL even when messages use an origin", async () => {
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const props = mocks.props;
    const url = props.source.baseUrl;
    const origin = new URL(url).origin;
    expect(props.onShouldStartLoadWithRequest({ url })).toBe(true);
    expect(props.onShouldStartLoadWithRequest({ url: `${url}#page=3` })).toBe(
      true,
    );
    for (const rejected of [
      origin,
      `${origin}/`,
      `${origin}/mobile-pdf/other`,
      `${origin}/settings`,
      `${url}?redirect=https://web.test`,
      "file:///data/reader.html",
      "about:blank",
      "intent://external",
      "https://unrelated.test/mobile-pdf/book",
    ]) {
      await act(async () => {
        expect(props.onShouldStartLoadWithRequest({ url: rejected })).toBe(
          false,
        );
      });
    }
  });

  it("notifies native domains only for confirmed same-session changes, not viewport movement", async () => {
    const changed = vi.fn();
    const unsubscribe = subscribeContentProgressChanged(changed);
    const invalidate = vi.spyOn(cache, "invalidate");
    try {
      renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
      await screen.findByTestId("native-pdf-webview");
      const props = mocks.props;
      await act(async () => {
        message(props, {
          type: "PAGE_CHANGED",
          sourceId: "pdf:book:0",
          pageIndex: 2,
        });
        message(props, {
          type: "PDF_CONTENT_CHANGED",
          sourceId: "pdf:other:0",
          operation: "progress",
        });
      });
      expect(changed).not.toHaveBeenCalled();
      await act(async () => {
        message(props, {
          type: "PDF_CONTENT_CHANGED",
          sourceId: "pdf:book:0",
          operation: "progress",
        });
      });
      expect(changed).toHaveBeenCalledWith({
        sourceType: "pdf",
        sourceId: "pdf:book:0",
        status: "progress",
        origin: "mobile",
      });
      await act(async () => {
        message(props, {
          type: "PDF_CONTENT_CHANGED",
          sourceId: "pdf:book:0",
          operation: "ocr",
        });
      });
      expect(invalidate).toHaveBeenCalledWith(["ocr-result"]);
      expect(invalidate).not.toHaveBeenCalledWith(["visual-content"]);
      await act(async () => {
        cache.setScope("other-account");
        cache.setScope(scope);
      });
      await act(async () => {
        message(props, {
          type: "PDF_CONTENT_CHANGED",
          sourceId: "pdf:book:0",
          operation: "progress",
        });
      });
      expect(changed).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });
  it.each(["origin", "reader-url"])(
    "routes only trusted, session-bound %s PDF cache requests to the existing native storage",
    async (kind) => {
      renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
      await screen.findByTestId("native-pdf-webview");
      const props = mocks.props;
      const owner = bootstrap(props).session;
      const url =
        kind === "origin"
          ? new URL(props.source.baseUrl).origin
          : props.source.baseUrl;
      const key = createCacheKey({
        domain: "visual-content",
        representation: "pdf-manifest-v1",
        id: owner.sourceId,
        parameters: {},
      });
      const packet = {
        type: "PDF_CACHE_REQUEST",
        requestId: 1,
        expiresAt: Date.now() + 1500,
        operation: "read",
        key,
      };
      const replies = () =>
        mocks.inject.mock.calls
          .map(([script]) => {
            const literal = /data: (".*") }/.exec(script)?.[1];
            return literal
              ? (unwrapPdfReaderMessage(JSON.parse(literal), owner) as {
                  type: string;
                  requestId: number;
                })
              : null;
          })
          .filter((row) => row?.type === "PDF_CACHE_RESULT");
      await act(async () => {
        message(props, packet, owner, "https://other.test/mobile-pdf/book");
        message(props, packet, owner, "https://other.test");
        message(props, packet, { ...owner, id: "another-reader-session" }, url);
        message(props, packet, { ...owner, scope: "another-account" }, url);
        message(props, packet, { ...owner, sourceId: "pdf:other:0" }, url);
      });
      expect(replies()).toHaveLength(0);
      await act(async () => {
        message(props, packet, owner, url);
      });
      await waitFor(() =>
        expect(replies()).toContainEqual({
          type: "PDF_CACHE_RESULT",
          requestId: 1,
          ok: true,
          result: { generation: 0, entry: null },
        }),
      );
      const payload = JSON.stringify({
        id: owner.sourceId,
        source_type: "pdf",
        title: "Native manifest",
        metadata: {
          document_revision: `sha256:${"a".repeat(64)}`,
          page_count: 1,
          page_refs: [{ index: 0, asset_path: "pages/0" }],
        },
      });
      await act(async () => {
        message(
          props,
          {
            ...packet,
            requestId: 2,
            operation: "commit",
            generation: 0,
            entry: {
              schema: 1,
              scope,
              key,
              domain: "visual-content",
              representation: "pdf-manifest-v1",
              payload,
              validatedAt: Date.now(),
              retainUntil: Date.now() + 60000,
            },
          },
          owner,
          url,
        );
      });
      await waitFor(() =>
        expect(replies()).toContainEqual(
          expect.objectContaining({
            requestId: 2,
            ok: true,
            result: expect.objectContaining({ status: "stored" }),
          }),
        ),
      );
      expect((await storage.read(scope, key, Date.now())).entry?.payload).toBe(
        payload,
      );
      await act(async () => {
        message(
          props,
          {
            ...packet,
            requestId: 3,
            key: key.replace("pdf:book:0", "pdf:other:0"),
          },
          owner,
          url,
        );
      });
      await waitFor(() =>
        expect(replies()).toContainEqual({
          type: "PDF_CACHE_RESULT",
          requestId: 3,
          ok: false,
        }),
      );
    },
  );

  it("keeps the reader lifetime for non-loading Android history notifications", async () => {
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const props = mocks.props;
    const owner = bootstrap(props).session;

    // Android also maps doUpdateVisitedHistory to onLoadStart, including
    // same-document history.replaceState notifications with loading=false.
    await act(async () => {
      props.onLoadStart({
        nativeEvent: { url: props.source.baseUrl, loading: false },
      });
      props.onLoadStart({
        nativeEvent: { url: props.source.baseUrl, loading: true },
      });
    });
    expect(bootstrap().session.id).toBe(owner.id);
    expect(mocks.stopLoading).not.toHaveBeenCalled();

    await act(async () => {
      props.onLoadStart({
        nativeEvent: { url: props.source.baseUrl, loading: false },
      });
      message(props, {
        type: "PDF_READY",
        sourceId: owner.sourceId,
        pageCount: 3,
        documentRevision: `sha256:${"a".repeat(64)}`,
      });
      message(props, {
        type: "PDF_PAGE_RENDERED",
        sourceId: owner.sourceId,
        pageIndex: 0,
        documentRevision: `sha256:${"a".repeat(64)}`,
      });
    });
    await waitFor(() => expect(screen.queryByText("Loading PDF…")).toBeNull());
    expect(bootstrap().session.id).toBe(owner.id);
    expect(mocks.stopLoading).not.toHaveBeenCalled();
  });

  it.each(["late cache", "server fallback"] as const)(
    "validates a PDF manifest through %s before saving in native SQLite",
    async (confirmation) => {
      localFixture = await createMobileLocalFixture(cache);
      vi.spyOn(authService, "getVerifiedLocalSubject").mockResolvedValue(
        "user-a",
      );
      credentials.set("token_expiry", String(Date.now() + 60 * 60_000));
      const sourceId = "pdf:book:0";
      const revision = `sha256:${"a".repeat(64)}`;
      const newerRevision = `sha256:${"b".repeat(64)}`;
      const body = (document_revision: string) => ({
        id: sourceId,
        source_type: "pdf",
        title: "Station Garden",
        metadata: {
          document_revision,
          page_count: 1,
          page_refs: [{ index: 0, asset_path: "pages/0" }],
        },
      });
      let serverRevision = revision;
      const fetch = vi.fn(async () => Response.json(body(serverRevision)));
      vi.stubGlobal("fetch", fetch);
      renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
      await screen.findByTestId("native-pdf-webview");
      const props = mocks.props;
      const owner = bootstrap(props).session;
      const clientId = "11111111-1111-4111-8111-111111111111";
      const request = (requestId: number, payload: Record<string, unknown>) =>
        act(async () => {
          message(props, {
            type: "PDF_ANNOTATIONS_REQUEST",
            requestId,
            expiresAt: Date.now() + 1_500,
            ...payload,
          });
        });
      const expectReply = (reply: Record<string, unknown>) =>
        waitFor(() => {
          const replies = readerReplies(owner);
          expect(replies).toContainEqual(
            expect.objectContaining({
              type: "PDF_ANNOTATIONS_RESULT",
              ...reply,
            }),
          );
        });
      const value = {
        source_type: "pdf",
        source_id: sourceId,
        annotation_type: "highlight",
        document_revision: revision,
        page_index: 0,
        text: "the garden path",
        rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.1 }],
        color: "yellow",
      };
      if (confirmation === "late cache") {
        const read = storage.read.bind(storage);
        vi.spyOn(storage, "read").mockImplementationOnce(async (...args) => {
          const absent = await read(...args);
          const now = Date.now();
          const payload = JSON.stringify(body(revision));
          await storage.commit(
            {
              schema: 1,
              scope,
              key: args[1],
              domain: "visual-content",
              representation: "pdf-manifest-v1",
              payload,
              bytes: payload.length,
              validatedAt: now,
              accessedAt: now,
              retainUntil: now + 60_000,
            },
            absent.generation,
            CLIENT_CACHE_LIMITS,
            now,
          );
          return absent;
        });
      }
      await request(1, { operation: "create", value, clientId });
      const annotation = expect.objectContaining({
        client_id: clientId,
        text: value.text,
      });
      await expectReply({ requestId: 1, ok: true, result: annotation });
      expect(fetch).toHaveBeenCalledTimes(
        confirmation === "late cache" ? 0 : 1,
      );
      await storage.invalidate(scope, ["visual-content"]);
      serverRevision = newerRevision;
      await request(2, {
        operation: "create",
        value,
        clientId: "22222222-2222-4222-8222-222222222222",
      });
      await expectReply({ requestId: 2, ok: false, code: "conflict" });
      await request(3, { operation: "list", sourceId, revision });
      await expectReply({
        requestId: 3,
        ok: true,
        result: expect.objectContaining({ items: [annotation] }),
      });
      expect(fetch).toHaveBeenCalledTimes(
        confirmation === "late cache" ? 1 : 2,
      );
      expect(fetch).toHaveBeenLastCalledWith(
        `${baseUrl}/api/content/local-manifest?source_id=pdf%3Abook%3A0`,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    },
  );

  it("recreates all PDF business ports when a document reload resets renderer request IDs", async () => {
    vi.spyOn(mobilePageProgressStore, "read").mockResolvedValue(
      "retained-native-bookmark",
    );
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const oldProps = mocks.props;
    const oldOwner = bootstrap(oldProps).session;
    const revision = `sha256:${"a".repeat(64)}`;
    const progressKey = pageProgressKey({
      scope,
      sourceType: "pdf",
      sourceId: oldOwner.sourceId,
      revision,
      pageCount: 3,
    });
    const cacheKey = createCacheKey({
      domain: "visual-content",
      representation: "pdf-manifest-v1",
      id: oldOwner.sourceId,
      parameters: {},
    });
    const request = (props: any, requestId: number) => {
      const expiresAt = Date.now() + 1_500;
      message(props, {
        type: "PDF_PROGRESS_REQUEST",
        requestId,
        expiresAt,
        operation: "read",
        key: progressKey,
      });
      message(props, {
        type: "PDF_CACHE_REQUEST",
        requestId,
        expiresAt,
        operation: "read",
        key: cacheKey,
      });
      message(props, {
        type: "PDF_ANNOTATIONS_REQUEST",
        requestId,
        expiresAt,
        operation: "list",
        sourceId: oldOwner.sourceId,
        revision,
      });
    };
    const replies = (owner: PdfReaderSession) =>
      mocks.inject.mock.calls.flatMap(([script]) => {
        const literal = /data: (".*") }/.exec(script)?.[1];
        const reply = literal
          ? unwrapPdfReaderMessage(JSON.parse(literal), owner)
          : null;
        return reply ? [reply] : [];
      });
    const expectedReplies = (requestId: number) => [
      {
        type: "PDF_PROGRESS_RESULT",
        requestId,
        ok: true,
        result: "retained-native-bookmark",
      },
      {
        type: "PDF_CACHE_RESULT",
        requestId,
        ok: true,
        result: { generation: 0, entry: null },
      },
      // This fixture has no local-data runtime. Its real annotation host must
      // still reply with the honest storage error, not silently drop the ID.
      {
        type: "PDF_ANNOTATIONS_RESULT",
        requestId,
        ok: false,
        code: "storage-unavailable",
      },
    ];
    await act(async () => {
      oldProps.onLoadStart?.({
        nativeEvent: { url: `${baseUrl}/mobile-pdf/another-book` },
      });
      oldProps.onLoadStart?.({ nativeEvent: { url: oldProps.source.baseUrl } });
      request(oldProps, 3);
    });
    await waitFor(() =>
      expect(replies(oldOwner)).toEqual(
        expect.arrayContaining(expectedReplies(3)),
      ),
    );
    expect(bootstrap().session.id).toBe(oldOwner.id);
    expect(mocks.stopLoading).not.toHaveBeenCalled();

    // WKWebView/Android emit a new top-level load when window.location.reload
    // replaces the JavaScript document but leaves its native host mounted.
    await act(async () => {
      oldProps.onLoadStart?.({ nativeEvent: { url: oldProps.source.baseUrl } });
    });
    await screen.findByTestId("native-pdf-webview");
    const newProps = mocks.props;
    const newOwner = bootstrap(newProps).session;
    await act(async () => {
      newProps.onLoadStart?.({ nativeEvent: { url: newProps.source.baseUrl } });
      request(newProps, 1);
    });
    await waitFor(() =>
      expect(replies(newOwner)).toEqual(
        expect.arrayContaining(expectedReplies(1)),
      ),
    );
    expect(newOwner).toEqual({ ...oldOwner, id: newOwner.id });
    expect(newOwner.id).not.toBe(oldOwner.id);
    expect(mocks.stopLoading).toHaveBeenCalledTimes(1);
    expect(bootstrap().session.id).toBe(newOwner.id);

    mocks.inject.mockClear();
    await act(async () => {
      request(oldProps, 4);
      // Retired document callbacks cannot restart the replacement again.
      oldProps.onLoadStart?.({ nativeEvent: { url: oldProps.source.baseUrl } });
      message(
        newProps,
        { type: "PDF_INTERACTION", sourceId: oldOwner.sourceId },
        oldOwner,
      );
    });
    expect(replies(oldOwner)).toHaveLength(0);
    expect(bootstrap().session.id).toBe(newOwner.id);
  });

  it("drains an admitted bookmark CAS across reload without delivering old storage or auth replies", async () => {
    let finishSave!: () => void;
    let finishAuth!: () => void;
    let saved: string | null = null;
    vi.spyOn(mobilePageProgressStore, "read").mockImplementation(
      async () => saved,
    );
    const save = vi
      .spyOn(mobilePageProgressStore, "compareAndSet")
      .mockImplementation(
        async (_key, _expected, next) =>
          new Promise<boolean>((resolve) => {
            finishSave = () => {
              saved = next;
              resolve(true);
            };
          }),
      );
    vi.mocked(authService.refreshAccessToken).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishAuth = resolve;
        }),
    );
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const oldProps = mocks.props;
    const oldOwner = bootstrap(oldProps).session;
    const bookmark = {
      schema: 1,
      scope,
      sourceType: "pdf" as const,
      sourceId: oldOwner.sourceId,
      revision: `sha256:${"a".repeat(64)}`,
      pageCount: 3,
      pageIndex: 2,
      completed: false,
      pending: true,
      baseVersion: "b".repeat(64),
      writeId: "accepted-before-reload",
    };
    const key = pageProgressKey(bookmark);
    const next = JSON.stringify(bookmark);
    await act(async () => {
      oldProps.onLoadStart({ nativeEvent: { url: oldProps.source.baseUrl } });
      message(oldProps, {
        type: "PDF_PROGRESS_REQUEST",
        requestId: 3,
        expiresAt: Date.now() + 1_500,
        operation: "compareAndSet",
        key,
        expected: null,
        next,
      });
      message(oldProps, {
        type: "PDF_AUTH_REQUIRED",
        sourceId: oldOwner.sourceId,
        requestId: 4,
      });
    });
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(key, null, next);
      expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      oldProps.onLoadStart({ nativeEvent: { url: oldProps.source.baseUrl } });
      // This same-turn message arrives before React has unmounted the old view.
      message(oldProps, {
        type: "WORD_TAPPED",
        sourceId: oldOwner.sourceId,
        pageIndex: 0,
        text: "retired",
      });
    });
    await screen.findByTestId("native-pdf-webview");
    const newProps = mocks.props;
    const newOwner = bootstrap(newProps).session;
    expect(newOwner.id).not.toBe(oldOwner.id);
    mocks.inject.mockClear();
    await act(async () => {
      finishSave();
      finishAuth();
    });
    expect(saved).toBe(next);
    expect(mocks.openLookup).not.toHaveBeenCalled();
    expect(mocks.inject).not.toHaveBeenCalled();
    await act(async () => {
      message(newProps, {
        type: "PDF_PROGRESS_REQUEST",
        requestId: 1,
        expiresAt: Date.now() + 1_500,
        operation: "read",
        key,
      });
    });
    await waitFor(() => {
      const literal = /data: (".*") }/.exec(
        mocks.inject.mock.lastCall?.[0],
      )?.[1];
      expect(
        literal && unwrapPdfReaderMessage(JSON.parse(literal), newOwner),
      ).toEqual({
        type: "PDF_PROGRESS_RESULT",
        requestId: 1,
        ok: true,
        result: next,
      });
    });
  });

  it("does not stop the live native WebView during a StrictMode effect probe", async () => {
    renderWithProviders(
      <React.StrictMode>
        <WebViewPdfReaderScreen itemId="book" />
      </React.StrictMode>,
    );
    await screen.findByTestId("native-pdf-webview");
    expect(mocks.stopLoading).not.toHaveBeenCalled();
    expect(
      mocks.inject.mock.calls.some(([script]) => script.includes("RETIRE")),
    ).toBe(false);
    await act(async () => {
      cache.setScope(null);
    });
    expect(mocks.stopLoading).toHaveBeenCalled();
  });
  it("opens an admitted reader using the stored token without waiting for a refresh and without persistent token injection", async () => {
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const value = bootstrap();
    expect(value.session).toMatchObject({
      scope,
      baseUrl,
      sourceId: "pdf:book:0",
    });
    expect(value.accessToken).toBe("expired-native-token");
    expect(mocks.props.source).toEqual({
      baseUrl: `${baseUrl}/mobile-pdf/book`,
      html: `<div id="root" data-pdf-host="${value.session.id}"></div>`,
    });
    expect(mocks.props.cacheEnabled).not.toBe(false);
    expect(authService.refreshAccessToken).not.toHaveBeenCalled();
    expect(mocks.props.injectedJavaScriptBeforeContentLoaded).toBeUndefined();
    expect(mocks.props.injectedJavaScript).not.toContain("token_expiry");
    expect(mocks.props.injectedJavaScript).not.toContain("localStorage");
    expect(mocks.props.allowFileAccess).toBe(false);
    expect(mocks.props.allowUniversalAccessFromFileURLs).toBe(false);
  });

  it("does not load the website when the packaged asset is damaged", async () => {
    mocks.readReader.mockRejectedValueOnce(new Error("corrupt package"));
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByText("PDF could not be opened");
    expect(mocks.props).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Reload PDF reader" }));
    await screen.findByTestId("native-pdf-webview");
    expect(mocks.props.source.html).toContain(bootstrap().session.id);
    expect(mocks.props.source.uri).toBeUndefined();
  });

  it("restarts from the packaged document, never by navigating to its logical URL", async () => {
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const props = mocks.props;
    const owner = bootstrap(props).session;
    await act(async () => {
      props.onLoadStart({ nativeEvent: { url: props.source.baseUrl } });
      expect(
        props.onShouldStartLoadWithRequest({ url: props.source.baseUrl }),
      ).toBe(false);
      message(props, { type: "PDF_RELOAD", sourceId: owner.sourceId });
    });
    await waitFor(() => expect(bootstrap().session.id).not.toBe(owner.id));
    expect(mocks.props.source.html).not.toContain(owner.id);
  });

  it("replaces the native diagnostic error page with safe reader recovery", async () => {
    vi.stubGlobal("__DEV__", false);
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const props = mocks.props;
    const owner = bootstrap(props).session;
    const diagnostic = "NSURLErrorDomain: private/native/path -1005";
    const errorPage = props.renderError("NSURLErrorDomain", -1005, diagnostic);
    expect(errorPage.type).toBe(View);
    expect(errorPage.props.children).toBeUndefined();
    await act(async () => {
      props.onError({
        nativeEvent: { url: props.source.baseUrl, description: diagnostic },
      });
    });
    expect(screen.queryByText(diagnostic)).toBeNull();
    expect(screen.getByText("PDF could not be opened")).toBeTruthy();
    mocks.canGoBack.mockReturnValueOnce(false);
    fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(mocks.replace).toHaveBeenCalledWith("/(tabs)/library");
    fireEvent.press(screen.getByRole("button", { name: "Reload PDF reader" }));
    await waitFor(() => expect(bootstrap().session.id).not.toBe(owner.id));
  });

  it("opens retained local admission without a bearer and keeps native progress after days", async () => {
    // Advance the installed clock, not the Date.now function captured by the host.
    vi.useFakeTimers({ toFake: ["Date"] });
    credentials.clear();
    useAuthStore.setState({ displayUntil: null, retainedLocalAccess: true });
    vi.spyOn(mobilePageProgressStore, "read").mockResolvedValue(
      "saved-native-bookmark",
    );
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const props = mocks.props,
      owner = bootstrap(props).session;
    expect(owner).toMatchObject({
      version: 2,
      admission: "retained-local",
      displayUntil: null,
      scope,
    });
    expect(bootstrap(props).accessToken).toBeNull();
    const later = Date.now() + 3 * 86_400_000;
    vi.setSystemTime(later);
    const key = pageProgressKey({
      scope,
      sourceType: "pdf",
      sourceId: owner.sourceId,
      revision: `sha256:${"a".repeat(64)}`,
      pageCount: 1,
    });
    await act(async () => {
      message(props, {
        type: "PDF_PROGRESS_REQUEST",
        requestId: 1,
        operation: "read",
        key,
        expiresAt: later + 1_500,
      });
    });
    await waitFor(() =>
      expect(mobilePageProgressStore.read).toHaveBeenCalledWith(key),
    );
    expect(authService.refreshAccessToken).not.toHaveBeenCalled();
    expect(bootstrap().session.id).toBe(owner.id);
    await act(async () => {
      useAuthStore.setState({ user: null, retainedLocalAccess: false });
    });
    expect(screen.queryByTestId("native-pdf-webview")).toBeNull();
    await act(async () => {
      message(props, {
        type: "WORD_TAPPED",
        sourceId: owner.sourceId,
        pageIndex: 0,
        text: "retired",
        context: "retired",
      });
    });
    expect(mocks.openLookup).not.toHaveBeenCalled();
  });

  it("replaces a leased reader on downgrade and closes it when local access ends", async () => {
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const leased = bootstrap().session;
    expect(leased.version).toBe(1);
    await act(async () => {
      useAuthStore.setState({ displayUntil: null, retainedLocalAccess: true });
    });
    await screen.findByTestId("native-pdf-webview");
    expect(bootstrap().session.version).toBe(2);
    expect(bootstrap().session.id).not.toBe(leased.id);
    await act(async () => {
      useAuthStore.setState({ retainedLocalAccess: false });
    });
    expect(screen.queryByTestId("native-pdf-webview")).toBeNull();
  });

  it("does not treat a saved profile with a null lease as retained authority", async () => {
    credentials.clear();
    useAuthStore.setState({ displayUntil: null, retainedLocalAccess: false });
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByText("Sign in to open this PDF, then try again.");
    expect(screen.queryByTestId("native-pdf-webview")).toBeNull();
  });

  it("coalesces native renewal and replies to each request without replacing the reader", async () => {
    let resolve!: () => void;
    vi.mocked(authService.refreshAccessToken).mockImplementation(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const props = mocks.props;
    const owner = bootstrap(props).session;
    const replies = () => readerReplies(owner);
    await act(async () => {
      message(props, {
        type: "PDF_AUTH_REQUIRED",
        sourceId: owner.sourceId,
        requestId: 7,
      });
      message(props, {
        type: "PDF_AUTH_REQUIRED",
        sourceId: owner.sourceId,
        requestId: 8,
      });
    });
    await waitFor(() =>
      expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      credentials.set("access_token", "renewed-native-token");
      resolve();
    });
    await waitFor(() => {
      for (const requestId of [7, 8]) {
        expect(replies()).toContainEqual({
          type: "SET_AUTH",
          requestId,
          accessToken: "renewed-native-token",
        });
      }
    });
    expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(bootstrap().session.id).toBe(owner.id);
    expect(mocks.stopLoading).not.toHaveBeenCalled();
  });

  it("replaces the WebView during batched A -> B -> A and rejects old messages and a held auth completion", async () => {
    let resolve!: () => void;
    vi.mocked(authService.refreshAccessToken).mockImplementation(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const oldProps = mocks.props;
    const oldOwner = bootstrap(oldProps).session;
    await act(async () => {
      message(oldProps, {
        type: "PDF_AUTH_REQUIRED",
        sourceId: "pdf:book:0",
        requestId: 41,
      });
    });
    await waitFor(() =>
      expect(authService.refreshAccessToken).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      authService.setSessionScope("account-b");
      cache.setScope("account-b");
      authService.setSessionScope(scope);
      cache.setScope(scope);
      credentials.set("access_token", "new-lifetime-token");
    });
    await screen.findByTestId("native-pdf-webview");
    expect(bootstrap().session.id).not.toBe(oldOwner.id);
    expect(bootstrap().accessToken).toBe("new-lifetime-token");
    const lookup = {
      type: "WORD_TAPPED",
      sourceId: "pdf:book:0",
      pageIndex: 0,
      text: "old",
      context: "old text",
    };
    await act(async () => {
      message(oldProps, lookup);
      message(mocks.props, lookup, oldOwner);
      resolve();
    });
    expect(mocks.openLookup).not.toHaveBeenCalled();
    expect(
      mocks.inject.mock.calls.some(([script]) => script.includes("SET_AUTH")),
    ).toBe(false);
    expect(
      mocks.inject.mock.calls.some(([script]) => script.includes("RETIRE")),
    ).toBe(true);
  });

  it("checks the native message URL as well as the immutable session", async () => {
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const payload = {
      type: "WORD_TAPPED",
      sourceId: "pdf:book:0",
      pageIndex: 0,
      text: "valid",
      context: "valid context",
    };
    await act(async () => {
      message(
        mocks.props,
        payload,
        bootstrap().session,
        "https://unrelated.test/mobile-pdf/book",
      );
    });
    expect(mocks.openLookup).not.toHaveBeenCalled();
    await act(async () => {
      message(mocks.props, payload);
    });
    expect(mocks.openLookup).toHaveBeenCalledTimes(1);
  });

  it("offers PDF selection controls in the native header and reveals colors on demand", async () => {
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    expect(bootstrap()).toHaveProperty("nativeSelectionHeader", true);
    const owner = bootstrap().session;
    const sourceId = owner.sourceId;
    const updateSelection = (selection: unknown) =>
      message(mocks.props, {
        type: "PDF_SELECTION_HEADER",
        sourceId,
        selection,
      });
    const actions = () =>
      mocks.inject.mock.calls.flatMap(([script]) => {
        const literal = /data: (".*") }/.exec(script)?.[1];
        const command = literal
          ? unwrapPdfReaderMessage(JSON.parse(literal), owner)
          : null;
        return command &&
          (command as { type: string }).type === "PDF_SELECTION_ACTION"
          ? [command]
          : [];
      });
    await act(async () => {
      message(mocks.props, {
        type: "PDF_PAGE_RENDERED",
        sourceId,
        pageIndex: 0,
      });
      updateSelection({ id: 3, canHighlight: true, canLookup: true });
    });
    expect(screen.queryByTestId("native-pdf-title")).not.toBeNull();
    expect(screen.queryByLabelText("Highlight Green")).toBeNull();
    fireEvent.press(screen.getByLabelText("Lookup selection"));
    expect(actions()).toEqual([
      { type: "PDF_SELECTION_ACTION", selectionId: 3, action: "lookup" },
    ]);
    fireEvent.press(screen.getByLabelText("Highlight"));
    expect(screen.queryByTestId("native-pdf-title")).toBeNull();
    for (const color of ["Yellow", "Green", "Blue", "Pink", "Purple"]) {
      expect(screen.queryByLabelText(`Highlight ${color}`)).not.toBeNull();
    }
    expect(actions()).toHaveLength(1);
    fireEvent.press(screen.getByLabelText("Highlight Green"));
    expect(actions().at(-1)).toEqual({
      type: "PDF_SELECTION_ACTION",
      selectionId: 3,
      action: "highlight",
      color: "green",
    });
    await act(async () => updateSelection(null));
    expect(screen.queryByTestId("native-pdf-title")).not.toBeNull();
    expect(screen.queryByTestId("native-pdf-selection-actions")).toBeNull();

    await act(async () =>
      updateSelection({ id: 4, canHighlight: true, canLookup: false }),
    );
    expect(screen.queryByLabelText("Lookup selection")).toBeNull();
    fireEvent.press(screen.getByLabelText("Clear"));
    expect(actions().at(-1)).toEqual({
      type: "PDF_SELECTION_ACTION",
      selectionId: 4,
      action: "clear",
    });
  });

  it("offers a direct reload for revision conflicts without an automatic conflict loop", async () => {
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const oldOwner = bootstrap().session;
    await act(async () => {
      message(mocks.props, {
        type: "PDF_ERROR",
        sourceId: "pdf:book:0",
        code: "document_revision_changed",
        status: 409,
        retryable: true,
      });
    });
    expect(
      mocks.inject.mock.calls.some(([script]) => script.includes("SET_AUTH")),
    ).toBe(false);
    expect(authService.refreshAccessToken).not.toHaveBeenCalled();
    fireEvent.press(screen.getByRole("button", { name: "Reload PDF reader" }));
    await waitFor(() => expect(bootstrap().session.id).not.toBe(oldOwner.id));
  });

  it.each(["missing", "expired"])(
    "does not open a WebView for %s native admission",
    async (kind) => {
      if (kind === "missing") cache.setScope(null);
      else useAuthStore.setState({ displayUntil: Date.now() - 1 });
      renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
      await screen.findByText("Sign in to open this PDF, then try again.");
      expect(screen.queryByTestId("native-pdf-webview")).toBeNull();
      expect(authService.refreshAccessToken).not.toHaveBeenCalled();
    },
  );
});
