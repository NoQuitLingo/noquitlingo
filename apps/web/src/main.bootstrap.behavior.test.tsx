import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  nativeMode: vi.fn(),
  locale: vi.fn(),
  render: vi.fn(),
  bindBrowser: vi.fn(),
  nativeEntry: vi.fn(),
  bootstrapReady: vi.fn(),
  queryClient: vi.fn(),
}));
vi.mock("react-dom/client", () => ({
  createRoot: () => ({ render: mocks.render }),
}));
vi.mock("@noquitlingo/i18n/react", () => ({ I18nProvider: () => null }));
vi.mock("./i18n/webI18n", () => ({ initializeWebI18n: mocks.locale }));
vi.mock("./api/auth", () => ({
  initializeAuthBaseUrlFromStorage: mocks.bindBrowser,
}));
vi.mock("./lib/nativePdfSession", () => ({
  waitForNativePdfBootstrap: mocks.bootstrapReady,
}));
vi.mock("./lib/nativePdfRuntime", () => ({
  initializeNativePdfRuntime: mocks.nativeMode,
}));
// This suite isolates bootstrap ordering, not the Native PDF/cache composition.
// Supply a real QueryClient through its root seam; the native runtime mock above
// deliberately does not install a real session or any browser business owners.
vi.mock("./lib/webClientCache", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  const client = new QueryClient();
  return {
    getWebClientReadQueryClient: () => {
      mocks.queryClient();
      return client;
    },
  };
});
vi.mock("./theme", () => ({
  initializeWebThemeFromStorage: () => mocks.order.push("theme"),
}));
vi.mock("./utils/logBridge", () => ({ initLogBridge: vi.fn() }));
vi.mock("./components/ui/Toast", () => ({ ToastProvider: () => null }));
vi.mock("./components/LogErrorBoundary", () => ({ default: () => null }));
vi.mock("./lib/browserRuntime", () => ({
  initializeBrowserRuntime: () => mocks.order.push("browser-runtime"),
}));

beforeEach(() => {
  vi.resetModules();
  vi.doMock("./views/pdf/NativePdfReaderApp", async () => {
    mocks.order.push("native-import");
    await mocks.nativeEntry();
    return { default: () => null };
  });
  vi.doMock("./App", () => {
    mocks.order.push("browser-import");
    return { default: () => null };
  });
  vi.doMock("./views/auth/TurnstileChallengePage", () => {
    mocks.order.push("challenge-import");
    return { default: () => null };
  });
  vi.clearAllMocks();
  mocks.order.length = 0;
  mocks.nativeEntry.mockResolvedValue(undefined);
  mocks.bootstrapReady.mockResolvedValue(true);
  delete window.noQuitLingoDesktop;
  document.body.innerHTML = '<div id="root"></div>';
  mocks.bindBrowser.mockImplementation(() => mocks.order.push("browser-auth"));
  mocks.nativeMode.mockImplementation(() => {
    mocks.order.push("native-bind");
    return "native";
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("Web/native bootstrap ordering", () => {
  it("loads the public bot-check WebView without PDF or account admission", async () => {
    window.history.replaceState(null, "", "/auth/bot-check");
    vi.stubGlobal("ReactNativeWebView", { postMessage: vi.fn() });
    mocks.locale.mockResolvedValue({ runtime: {} });
    await import("./main");
    await vi.waitFor(() => expect(mocks.render).toHaveBeenCalledOnce());
    expect(mocks.order).toContain("challenge-import");
    expect(mocks.bootstrapReady).not.toHaveBeenCalled();
    expect(mocks.nativeMode).not.toHaveBeenCalled();
    expect(mocks.bindBrowser).not.toHaveBeenCalled();
    expect(mocks.queryClient).not.toHaveBeenCalled();
    expect(mocks.order).not.toContain("browser-runtime");
    expect(mocks.order).not.toContain("browser-import");
    expect(mocks.order).not.toContain("native-import");
  });
  it.each([true, false])(
    "waits for credential delivery and respects document retirement (%s)",
    async (continueBootstrap) => {
      let release!: (value: boolean) => void;
      mocks.bootstrapReady.mockReturnValue(
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
      );
      mocks.locale.mockResolvedValue({ runtime: {} });
      await import("./main");
      await vi.waitFor(() =>
        expect(mocks.bootstrapReady).toHaveBeenCalledOnce(),
      );
      expect(mocks.nativeMode).not.toHaveBeenCalled();
      expect(mocks.order).not.toContain("native-import");
      expect(mocks.bindBrowser).not.toHaveBeenCalled();
      release(continueBootstrap);
      if (continueBootstrap) {
        await vi.waitFor(() => expect(mocks.render).toHaveBeenCalledOnce());
        expect(mocks.queryClient).toHaveBeenCalledOnce();
      } else {
        await Promise.resolve();
        expect(mocks.nativeMode).not.toHaveBeenCalled();
        expect(mocks.queryClient).not.toHaveBeenCalled();
        expect(mocks.render).not.toHaveBeenCalled();
      }
    },
  );
  it.each(["native", "invalid"])(
    "loads the %s entry while locale loads without browser side effects",
    async (mode) => {
      mocks.nativeMode.mockImplementation(() => {
        mocks.order.push("native-bind");
        return mode;
      });
      let resolveLocale!: (value: unknown) => void;
      mocks.locale.mockReturnValue(
        new Promise((resolve) => {
          resolveLocale = resolve;
        }),
      );
      await import("./main");
      await vi.waitFor(() => expect(mocks.order).toContain("native-import"));
      expect(mocks.order.indexOf("theme")).toBeLessThan(
        mocks.order.indexOf("native-bind"),
      );
      expect(mocks.order.indexOf("native-bind")).toBeLessThan(
        mocks.order.indexOf("native-import"),
      );
      expect(mocks.render).not.toHaveBeenCalled();
      expect(mocks.bindBrowser).not.toHaveBeenCalled();
      resolveLocale({ runtime: {} });
      await vi.waitFor(() => expect(mocks.render).toHaveBeenCalledOnce());
      expect(mocks.order).not.toContain("browser-runtime");
      expect(mocks.order).not.toContain("browser-import");
    },
  );

  it("waits for native modules even when the locale is already ready", async () => {
    mocks.locale.mockResolvedValue({ runtime: {} });
    let resolveEntry!: () => void;
    mocks.nativeEntry.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveEntry = resolve;
      }),
    );
    await import("./main");
    await vi.waitFor(() => expect(mocks.nativeEntry).toHaveBeenCalledOnce());
    expect(mocks.render).not.toHaveBeenCalled();
    resolveEntry();
    await vi.waitFor(() => expect(mocks.render).toHaveBeenCalledOnce());
    expect(mocks.bindBrowser).not.toHaveBeenCalled();
  });

  it("keeps browser imports behind locale readiness and account binding", async () => {
    mocks.nativeMode.mockReturnValue("browser");
    let resolveLocale!: (value: unknown) => void;
    mocks.locale.mockReturnValue(
      new Promise((resolve) => {
        resolveLocale = resolve;
      }),
    );
    await import("./main");
    await vi.waitFor(() => expect(mocks.locale).toHaveBeenCalledOnce());
    expect(mocks.bindBrowser).not.toHaveBeenCalled();
    expect(mocks.order).not.toContain("native-import");
    expect(mocks.order).not.toContain("browser-import");
    resolveLocale({ runtime: {} });
    await vi.waitFor(() => expect(mocks.render).toHaveBeenCalledOnce());
    expect(mocks.order.indexOf("browser-auth")).toBeLessThan(
      mocks.order.indexOf("browser-import"),
    );
    expect(mocks.order).toContain("browser-runtime");
  });
});
