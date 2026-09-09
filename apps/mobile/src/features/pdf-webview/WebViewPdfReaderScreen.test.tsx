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
import { authService } from "@lumoralingo/api";
import { useAuthStore } from "@lumoralingo/store";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
  createCacheKey,
} from "@lumoralingo/shared/client-cache";
import {
  wrapPdfReaderMessage,
  unwrapPdfReaderMessage,
  subscribeContentProgressChanged,
  type PdfReaderSession,
} from "@lumoralingo/shared";
import { renderWithProviders } from "../../test/renderWithProviders";
import { WebViewPdfReaderScreen } from "./WebViewPdfReaderScreen";

const mocks = vi.hoisted(() => ({
  props: null as any,
  inject: vi.fn(),
  stopLoading: vi.fn(),
  stopTts: vi.fn(),
  openLookup: vi.fn(),
  back: vi.fn(),
  serial: 0,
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
vi.mock("expo-crypto", () => ({
  randomUUID: () => `native-pdf-test-session-${++mocks.serial}`,
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ back: mocks.back }) }));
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
let cache: ClientReadCache;
let storage: ReturnType<typeof createMemoryCacheStorage>;
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => cache,
  openMobileCacheStorage: async () => storage,
  subscribeMobileCacheStorage: () => () => {},
}));
const baseUrl = "https://native.test";
const scope = createCacheScope(baseUrl, "account-a");
let credentials: Map<string, string>;
function bootstrap(props = mocks.props): {
  session: PdfReaderSession;
  accessToken: string;
} {
  return JSON.parse(
    /window\.__lumoraNativePdfBootstrap = (.*);/.exec(
      props.injectedJavaScriptBeforeContentLoaded,
    )![1],
  );
}
function message(
  props: any,
  payload: unknown,
  owner = bootstrap(props).session,
  url = props.source.uri,
) {
  return props.onMessage({
    nativeEvent: { url, data: wrapPdfReaderMessage(owner, payload) },
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.props = null;
  storage = createMemoryCacheStorage();
  cache = new ClientReadCache(storage);
  cache.setScope(scope);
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
    displayUntil: Date.now() + 60_000,
  });
  vi.spyOn(authService, "refreshAccessToken").mockResolvedValue({});
});
afterEach(async () => {
  await cleanupAsync();
  cache.dispose();
  vi.restoreAllMocks();
});

describe("native PDF host lifetime", () => {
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
  it("routes only trusted, session-bound PDF cache requests to the existing native storage", async () => {
    renderWithProviders(<WebViewPdfReaderScreen itemId="book" />);
    await screen.findByTestId("native-pdf-webview");
    const props = mocks.props;
    const owner = bootstrap(props).session;
    const key = createCacheKey({
      domain: "visual-content",
      representation: "pdf-manifest-v1",
      id: owner.sourceId,
      parameters: { locale: "en-US" },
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
    });
    expect(replies()).toHaveLength(0);
    await act(async () => {
      message(props, packet);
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
      message(props, {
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
      });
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
      message(props, {
        ...packet,
        requestId: 3,
        key: key.replace("pdf:book:0", "pdf:other:0"),
      });
    });
    await waitFor(() =>
      expect(replies()).toContainEqual({
        type: "PDF_CACHE_RESULT",
        requestId: 3,
        ok: false,
      }),
    );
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
    expect(authService.refreshAccessToken).not.toHaveBeenCalled();
    expect(mocks.props.injectedJavaScriptBeforeContentLoaded).not.toContain(
      "token_expiry",
    );
    expect(mocks.props.injectedJavaScriptBeforeContentLoaded).not.toContain(
      "localStorage.setItem('access_token'",
    );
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
        type: "PDF_ERROR",
        sourceId: "pdf:book:0",
        code: "auth_required",
        status: 401,
        retryable: true,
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
    fireEvent.press(screen.getByText("Try again"));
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
