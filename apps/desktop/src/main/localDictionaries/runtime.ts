import {
  session,
  WebContentsView,
  type BrowserWindow,
  type Session,
} from "electron";
import { randomUUID } from "node:crypto";
import {
  DictionaryWorkBudget,
  DictionaryWorkLimitError,
  isDictionaryResourcePath,
  validateDictionaryRuntimeRequest,
  dictionaryRuntimeDocument,
  type DictionaryRuntimeRequest,
  type DictionaryRuntimeResponse,
  type DictionaryRuntimeEvent,
  type DictionaryRuntimeBounds,
  type DeviceDocument,
  type LocalDictionaryErrorCode,
} from "@noquitlingo/shared/local-dictionaries";
import { canonicalDictionaryLogicalPath } from "@noquitlingo/shared/local-dictionaries/presentation";
import { DesktopDictionaryCatalog } from "./catalog";
import { DictionaryHostError } from "./helper";
import { dictionaryRuntimeEnabled } from "./runtimeGate";

type Open = Extract<DictionaryRuntimeRequest, { operation: "open" }>;
type Lease = {
  request: Open;
  origin: string;
  path: string;
  actionPath: string;
  controller: AbortController;
  window: BrowserWindow;
  view?: WebContentsView;
  html?: string;
  ready: boolean;
  requests: number;
  bytes: number;
  actions: number;
  scriptResources: Set<string>;
  disposeListeners: (() => void)[];
  heartbeat?: ReturnType<typeof setInterval>;
  deadline?: ReturnType<typeof setTimeout>;
};
const POLICY = "Connection-Allowlist";
const CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const headers = (mime: string) => ({
  "Content-Type": mime,
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": CSP,
  [POLICY]: "(); redirects=block; webrtc=block",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), payment=()",
});
const errorResponse = (status: number) =>
  new Response("unavailable", {
    status,
    headers: headers("text/plain; charset=utf-8"),
  });
function fail(code: LocalDictionaryErrorCode): never {
  throw new DictionaryHostError(code);
}
function resourceMime(path: string, destination: string) {
  // MIME admission follows the requested role after source admission, not a
  // special dictionary name or permission to read every neighboring .ini file.
  if (destination === "script") return "text/javascript";
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return (
    (
      {
        js: "text/javascript",
        mjs: "text/javascript",
        css: "text/css",
        json: "application/json",
        txt: "text/plain",
        ini: "text/plain",
        xml: "text/xml",
        svg: "image/svg+xml",
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        gif: "image/gif",
        webp: "image/webp",
        woff: "font/woff",
        woff2: "font/woff2",
        ttf: "font/ttf",
        otf: "font/otf",
        mp3: "audio/mpeg",
        wav: "audio/wav",
        ogg: "audio/ogg",
        m4a: "audio/mp4",
        spx: "audio/wav",
      } as Record<string, string>
    )[ext] ?? "application/octet-stream"
  );
}
function textBytes(bytes: Uint8Array): Uint8Array {
  const encoding =
    bytes[0] === 255 && bytes[1] === 254
      ? "utf-16le"
      : bytes[0] === 254 && bytes[1] === 255
        ? "utf-16be"
        : "utf-8";
  // Never relabel undecoded legacy bytes. Corpus-driven encoding extensions can
  // be added here; unsupported encodings fail locally rather than corrupting JS.
  return new TextEncoder().encode(
    new TextDecoder(encoding, { fatal: true }).decode(bytes),
  );
}

/** One host, one bounded nonpersistent session, fresh realm/origin per view.
 * No preload, publisher IPC, filesystem URLs, shell forwarding or network fallback.
 * This adapter remains separately gated until packaged/corpus/platform acceptance. */
export class DesktopDictionaryRuntime {
  private active?: Lease;
  private dictionarySession?: Session;
  private cleanup = Promise.resolve();
  private stopping = Promise.resolve();
  private readonly retired = new Set<WebContentsView>();
  private readonly budget = new DictionaryWorkBudget({
    active: 4,
    jobs: 16,
    bytes: 128 * 1024 * 1024,
  });
  constructor(
    private catalog: DesktopDictionaryCatalog,
    private getWindow: () => BrowserWindow | null,
    private emit: (event: DictionaryRuntimeEvent) => void,
  ) {
    catalog.subscribe(() => {
      const a = this.active;
      if (a && !this.authorized(a)) this.retire();
    });
  }
  private authorized(a: Lease) {
    return this.catalog
      .snapshot()
      .sources.some(
        (s) =>
          s.installationId === a.request.installationId &&
          s.revision === a.request.revision &&
          s.enabled &&
          s.status === "ready" &&
          s.resourcesConfigured,
      );
  }
  private current(a: Lease) {
    if (this.active !== a || a.controller.signal.aborted || !this.authorized(a))
      fail("source-changed");
  }
  private getSession() {
    if (this.dictionarySession) return this.dictionarySession;
    const s = session.fromPartition("dictionary-publisher", { cache: false });
    s.setSpellCheckerEnabled(false);
    s.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    s.setPermissionCheckHandler(() => false);
    s.setDevicePermissionHandler(() => false);
    s.on("will-download", (event) => event.preventDefault());
    s.webRequest.onBeforeRequest((details, callback) => {
      const a = this.active;
      const allowed =
        !!a &&
        !a.controller.signal.aborted &&
        details.url.startsWith(a.origin + "/");
      // Electron protocol Request does not retain Fetch.destination or the
      // browser-owned Sec-Fetch-Dest header. Observe Chromium resourceType here.
      if (
        allowed &&
        details.resourceType === "script" &&
        a.scriptResources.size < 512
      )
        a.scriptResources.add(new URL(details.url).pathname);
      callback({ cancel: !allowed });
    });
    s.protocol.handle("noquitlingo-dictionary", (request) =>
      this.respond(request),
    );
    this.dictionarySession = s;
    return s;
  }
  async request(raw: unknown): Promise<DictionaryRuntimeResponse> {
    let r: DictionaryRuntimeRequest;
    try {
      r = validateDictionaryRuntimeRequest(raw);
    } catch {
      return { status: "error", code: "invalid-request" };
    }
    if (!dictionaryRuntimeEnabled())
      return { status: "error", code: "unsupported" };
    try {
      if (r.operation === "close") {
        if (this.active?.request.viewId === r.viewId) this.retire();
      } else if (r.operation === "layout") {
        const a = this.active;
        if (a?.request.viewId === r.viewId) {
          this.current(a);
          a.request.bounds = r.bounds;
          this.layout(a);
        }
      } else await this.open(r);
      return { status: "ok" };
    } catch (error) {
      const code =
        error instanceof DictionaryHostError ||
        error instanceof DictionaryWorkLimitError
          ? (error.code as LocalDictionaryErrorCode)
          : "read-failed";
      if (this.active?.request.viewId === r.viewId) this.retire(code);
      return { status: "error", code };
    }
  }
  private layout(a: Lease) {
    if (!a.view || a.window.isDestroyed()) return;
    const zoom = a.window.webContents.getZoomFactor();
    const size = a.window.getContentBounds();
    const r = a.request.bounds;
    const x = Math.round(r.x * zoom),
      y = Math.round(r.y * zoom);
    const bounds = {
      x,
      y,
      width: Math.max(0, Math.min(Math.round(r.width * zoom), size.width - x)),
      height: Math.max(
        0,
        Math.min(Math.round(r.height * zoom), size.height - y),
      ),
    };
    if (bounds.width === 0 || bounds.height === 0) {
      // Hide without resizing the publisher document and disturbing its scroll.
      a.view.setVisible(false);
      return;
    }
    a.view.setBounds(bounds);
    a.view.setVisible(a.ready);
  }
  private async open(r: Open) {
    this.retire();
    const window = this.getWindow();
    if (!window || window.isDestroyed()) fail("worker-failed");
    const a: Lease = {
      request: r,
      origin: `noquitlingo-dictionary://${randomUUID()}.invalid`,
      path: "",
      actionPath: `/__actions_${randomUUID()}/`,
      window,
      controller: new AbortController(),
      ready: false,
      requests: 0,
      bytes: 0,
      actions: 0,
      scriptResources: new Set(),
      disposeListeners: [],
    };
    this.active = a;
    // Trusted timer, not a publisher-ready message. Infinite first-script loops
    // cannot hold the popup open indefinitely.
    a.deadline = setTimeout(() => {
      if (this.active === a) this.retire("worker-failed");
    }, 15_000);
    const cancelRead = () => {
      void this.catalog.request({ operation: "cancel", requestId: r.viewId });
    };
    a.controller.signal.addEventListener("abort", cancelRead, { once: true });
    const response = await this.catalog.request({
      operation: "document",
      installationId: r.installationId,
      revision: r.revision,
      documentId: r.documentId,
      requestId: r.viewId,
    });
    a.controller.signal.removeEventListener("abort", cancelRead);
    this.current(a);
    if (response.status !== "ok") fail(response.code);
    const document = response.data as DeviceDocument;
    const directory = this.catalog.presentationDirectory(r.installationId);
    a.path =
      "/" +
      (directory
        ? directory.split("/").map(encodeURIComponent).join("/") + "/"
        : "") +
      `__entry_${randomUUID()}.html`;
    a.html = dictionaryRuntimeDocument(
      document.text,
      directory,
      document.stylesheets,
      a.actionPath,
    );
    const s = this.getSession();
    await this.cleanup;
    await this.stopping;
    this.current(a);
    if (this.retired.size) fail("worker-failed");
    const view = (a.view = new WebContentsView({
      webPreferences: {
        session: s,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        webviewTag: false,
        plugins: false,
        webgl: false,
        navigateOnDragDrop: false,
        safeDialogs: true,
        disableDialogs: true,
        backgroundThrottling: false,
        spellcheck: false,
      },
    }));
    view.setBackgroundColor(r.theme.background);
    view.setVisible(false);
    window.contentView.addChildView(view);
    this.layout(a);
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("did-fail-load", (_event, _code, _description, _url, isMainFrame) => {
      if (isMainFrame && this.active === a && a.ready)
        this.retire("unsupported");
    });
    wc.on("will-navigate", (event) => {
      event.preventDefault();
      this.navigation(a, event.url);
    });
    wc.on("will-frame-navigate", (event) => {
      if (!event.isMainFrame) event.preventDefault();
    });
    wc.on("did-navigate", (_event, url) => {
      if (url !== a.origin + a.path && this.active === a)
        this.retire("unsupported");
    });
    wc.on("will-redirect", (event) => event.preventDefault());
    wc.on("will-attach-webview", (event) => event.preventDefault());
    wc.on("unresponsive", () => {
      if (this.active === a) this.retire("worker-failed");
    });
    wc.on("render-process-gone", () => {
      if (this.active === a) this.retire("worker-failed");
    });
    const retire = () => {
      if (this.active === a) this.retire();
    };
    window.on("closed", retire);
    window.on("hide", retire);
    window.on("minimize", retire);
    a.disposeListeners.push(() => {
      window.removeListener("closed", retire);
      window.removeListener("hide", retire);
      window.removeListener("minimize", retire);
    });
    window.webContents.on("did-start-navigation", retire);
    a.disposeListeners.push(() =>
      window.webContents.removeListener("did-start-navigation", retire),
    );
    await wc.loadURL(a.origin + a.path);
    this.current(a);
    const preserve =
      this.catalog
        .snapshot()
        .sources.find((source) => source.installationId === r.installationId)
        ?.themeMode === "dictionary";
    const theme = r.theme;
    await wc.insertCSS(
      `:root{color-scheme:${theme.colorScheme}}html{background:${theme.background}}body{font-family:${theme.fontFamily};font-size:${theme.fontSize}px;line-height:${theme.lineHeight}}${preserve ? "" : `html,body{background:${theme.background}!important;color:${theme.foreground}!important}`}`,
    );
    this.current(a);
    // Deny-all networking also rejects page-initiated document navigations
    // before will-navigate. Keep link clicks in this realm. The only forwarded
    // links are bounded format-level actions over the already local broker;
    // this is a compatibility adapter, not the security boundary.
    await wc.executeJavaScriptInIsolatedWorld(1001, [
      {
        code: `document.addEventListener("click", event => {
      const anchor = event.target?.closest?.("a[href]"); if (!anchor) return;
      const url = new URL(anchor.href, location.href);
      if (url.origin === location.origin && url.pathname === location.pathname && url.hash) return;
      event.preventDefault();
      if (url.href.startsWith(${JSON.stringify(a.origin + a.actionPath)})) fetch(url.href).catch(() => {});
    }, true);`,
      },
    ]);
    this.current(a);
    a.ready = true;
    clearTimeout(a.deadline);
    this.layout(a);
    let pendingSince = 0;
    a.heartbeat = setInterval(() => {
      if (this.active !== a || wc.isDestroyed()) return;
      if (pendingSince && performance.now() - pendingSince > 3000) {
        this.retire("worker-failed");
        return;
      }
      if (pendingSince) return;
      pendingSince = performance.now();
      void wc.executeJavaScriptInIsolatedWorld(1001, [{ code: "1" }]).then(
        () => {
          pendingSince = 0;
        },
        () => {
          if (this.active === a) this.retire("worker-failed");
        },
      );
    }, 1000);
  }
  private navigation(a: Lease, raw: string) {
    if (this.active !== a || a.controller.signal.aborted || !a.ready) return;
    const prefix = a.origin + a.actionPath;
    if (raw.startsWith(prefix)) {
      const path = raw.slice(prefix.length);
      const match = /^(entry|sound)\/(.*)$/.exec(path);
      if (!match) return;
      try {
        raw = match[1] + "://" + decodeURIComponent(match[2]);
      } catch {
        return;
      }
    }
    if (++a.actions > 64) {
      this.retire("limit-exceeded");
      return;
    }
    // Never forward arbitrary publisher navigation to the app/shell. Entry
    // navigation is a suggestion requiring a fresh trusted popup button press.
    if (/^entry:\/\//i.test(raw)) {
      let term: string;
      try {
        term = decodeURIComponent(raw.slice(8)).trim();
      } catch {
        return;
      }
      if (
        term &&
        !/[\u0000-\u001f\u007f]/.test(term) &&
        new TextEncoder().encode(term).length <= 1024
      )
        this.emit({ type: "entry", viewId: a.request.viewId, term });
    } else if (/^sound:\/\//i.test(raw) && a.view) {
      let logical: string | undefined;
      try {
        logical = canonicalDictionaryLogicalPath(
          decodeURIComponent(raw.slice(8)),
          decodeURIComponent(a.path.slice(1)),
        );
      } catch {
        return;
      }
      if (!logical) return;
      const url =
        a.origin + "/" + logical.split("/").map(encodeURIComponent).join("/");
      void a.view.webContents
        .executeJavaScriptInIsolatedWorld(
          1001,
          [
            {
              code: `globalThis.dictionaryAudio?.pause();globalThis.dictionaryAudio=new Audio(${JSON.stringify(url)});globalThis.dictionaryAudio.play().catch(()=>{});`,
            },
          ],
          true,
        )
        .catch(() => {});
    }
  }
  private async respond(request: Request): Promise<Response> {
    const a = this.active;
    if (!a) return errorResponse(410);
    let release: (() => void) | undefined;
    let streamAbort: (() => void) | undefined;
    try {
      this.current(a);
      const url = new URL(request.url);
      if (
        !request.url.startsWith(a.origin + "/") ||
        url.username ||
        url.password ||
        url.port ||
        request.method !== "GET" ||
        (!url.pathname.startsWith(a.actionPath) &&
          /%2f|%5c/i.test(url.pathname))
      )
        return errorResponse(403);
      if (++a.requests > 512) fail("limit-exceeded");
      if (url.pathname.startsWith(a.actionPath)) {
        this.navigation(a, request.url);
        return new Response("", {
          status: 200,
          headers: headers("text/plain"),
        });
      }
      const signal = AbortSignal.any([a.controller.signal, request.signal]);
      release = await this.budget.acquire(signal, 32 * 1024 * 1024);
      this.current(a);
      let bytes: Uint8Array, mime: string;
      if (url.pathname === a.path && a.html !== undefined) {
        bytes = new TextEncoder().encode(a.html);
        mime = "text/html; charset=utf-8";
      } else {
        const path = decodeURIComponent(url.pathname.slice(1));
        if (!isDictionaryResourcePath(path)) return errorResponse(403);
        bytes = await this.catalog.resource(
          a.request.installationId,
          a.request.revision,
          path,
          signal,
          "folder",
        );
        this.current(a);
        mime = resourceMime(
          path,
          a.scriptResources.has(url.pathname) ? "script" : request.destination,
        );
        if (
          mime.startsWith("text/") ||
          mime === "application/json" ||
          mime === "image/svg+xml"
        ) {
          bytes = textBytes(bytes);
          mime += "; charset=utf-8";
        }
      }
      this.current(a);
      if (signal.aborted) fail("cancelled");
      a.bytes += bytes.byteLength;
      if (a.bytes > 64 * 1024 * 1024) fail("limit-exceeded");
      // A response owns its reservation through actual stream delivery/cancel,
      // not merely until the protocol handler returns a Response object.
      const finish = release;
      let body: Uint8Array | undefined = bytes;
      const cleanup = () => {
        body = undefined;
        if (streamAbort) signal.removeEventListener("abort", streamAbort);
        finish?.();
      };
      const stream = new ReadableStream<Uint8Array>(
        {
          start: (controller) => {
            streamAbort = () => {
              controller.error(new Error("retired"));
              cleanup();
            };
            signal.addEventListener("abort", streamAbort, { once: true });
          },
          pull: (controller) => {
            try {
              this.current(a);
              if (signal.aborted) fail("cancelled");
              if (body) controller.enqueue(body);
              controller.close();
            } catch (error) {
              controller.error(error);
            } finally {
              cleanup();
            }
          },
          cancel: cleanup,
        },
        { highWaterMark: 0 },
      );
      release = undefined;
      return new Response(stream, { headers: headers(mime) });
    } catch (error) {
      if (
        (error instanceof DictionaryHostError ||
          error instanceof DictionaryWorkLimitError) &&
        error.code === "limit-exceeded"
      ) {
        if (this.active === a) this.retire("limit-exceeded");
      }
      return errorResponse(
        a.controller.signal.aborted
          ? 410
          : error instanceof DictionaryHostError &&
              error.code === "resource-missing"
            ? 404
            : 403,
      );
    } finally {
      release?.();
    }
  }
  /** Authority revoked now; execution stopped by native teardown; resource work
   * drains independently and keeps the aggregate budget until it actually ends. */
  retire(code?: LocalDictionaryErrorCode) {
    const a = this.active;
    if (!a) return;
    this.active = undefined;
    a.controller.abort();
    clearTimeout(a.deadline);
    clearInterval(a.heartbeat);
    for (const dispose of a.disposeListeners) dispose();
    const view = a.view;
    if (view) {
      view.setVisible(false);
      if (!a.window.isDestroyed()) a.window.contentView.removeChildView(view);
      const wc = view.webContents;
      if (!wc.isDestroyed()) {
        this.retired.add(view);
        wc.setAudioMuted(true);
        const escalation = setTimeout(() => {
          if (!wc.isDestroyed()) {
            wc.forcefullyCrashRenderer();
            wc.close({ waitForBeforeUnload: false });
          }
        }, 1000);
        this.stopping = new Promise<void>((resolve) => {
          const deadline = setTimeout(resolve, 2000);
          wc.once("destroyed", () => {
            clearTimeout(deadline);
            clearTimeout(escalation);
            this.retired.delete(view);
            resolve();
          });
        });
        if (code === "worker-failed") wc.forcefullyCrashRenderer();
        wc.close({ waitForBeforeUnload: false });
      }
    }
    if (this.dictionarySession) {
      const stopped = this.stopping,
        s = this.dictionarySession;
      this.cleanup = this.cleanup
        .then(() => stopped)
        .then(() => s.clearStorageData());
    }
    this.emit(
      code
        ? { viewId: a.request.viewId, type: "failed", code }
        : { viewId: a.request.viewId, type: "retired" },
    );
  }
}
