import { randomUUID } from "node:crypto";
import { ipcMain, net, protocol, session, type WebContents } from "electron";
import { normalizeBackendOrigin } from "@noquitlingo/shared/accounts";
import { isManagedCoverDeliveryUrl } from "@noquitlingo/shared/client-cache";
import { MAIN_IPC_CHANNELS } from "../shared/mainIpcChannels";

export const BACKEND_SCHEME = "noquitlingo-api";

// Discovery and provider sign-in can target a different server from the
// current account. Neither route is a caller-supplied URL forwarding endpoint.
type Route = { id: string; base: string };
const SIGN_IN_REQUESTS = new Set([
  "GET /api/auth/registration-status",
  "GET /api/auth/social/providers",
  "POST /api/auth/register",
  "POST /api/auth/invitations/check",
  "GET /api/auth/security-retry",
  "POST /api/auth/security-retry",
  "POST /api/auth/social/start",
  "POST /api/auth/social/finish",
  "POST /api/auth/social/desktop/finish",
]);
const API_HEADERS = [
  "accept",
  "accept-language",
  "authorization",
  "content-type",
  "content-range",
  "idempotency-key",
  "if-match",
  "if-none-match",
  "if-modified-since",
  "if-range",
  "range",
  "upload-offset",
  "x-noquitlingo-accept-delivery",
  "x-noquitlingo-local-retention",
];

export function createBackendTransport(
  getContents: () => WebContents | undefined,
  rendererOrigin: string,
) {
  let active: Route | undefined;
  let signIn: Route | undefined;

  function disconnect() {
    active = signIn = undefined;
  }

  function trustedFrame(details: {
    webContentsId?: number;
    frame?: Electron.WebFrameMain | null;
    initiatorOrigin?: string;
  }) {
    const contents = getContents();
    return Boolean(
      contents &&
      !contents.isDestroyed() &&
      details.webContentsId === contents.id &&
      details.frame === contents.mainFrame &&
      details.initiatorOrigin === rendererOrigin,
    );
  }

  function register() {
    ipcMain.handle(MAIN_IPC_CHANNELS.bindBackend, (event, slot, base) => {
      if (
        event.sender !== getContents() ||
        !event.senderFrame ||
        event.senderFrame !== event.sender.mainFrame ||
        new URL(event.senderFrame.url).origin !== rendererOrigin ||
        (slot !== "active" && slot !== "sign-in")
      )
        throw new Error("Invalid backend binding");
      if (slot === "active") disconnect();
      else signIn = undefined;
      if (base === null) return null;
      // An existing account can be pinned to a deployment prefix. New sign-in
      // choices are always bare origins.
      if (
        typeof base !== "string" ||
        normalizeBackendOrigin(base) !== base ||
        new URL(base).origin === rendererOrigin ||
        (slot === "sign-in" && new URL(base).origin !== base)
      )
        throw new Error("Invalid backend origin");
      const route = { id: randomUUID(), base };
      if (slot === "active") active = route;
      else signIn = route;
      return `${BACKEND_SCHEME}://${route.id}`;
    });

    const requests = session.defaultSession.webRequest;
    requests.onBeforeRequest(
      { urls: [`${BACKEND_SCHEME}://*/*`] },
      (details, done) => {
        done({
          cancel: details.resourceType !== "xhr" || !trustedFrame(details),
        });
      },
    );
    protocol.handle(BACKEND_SCHEME, async (request) => {
      const url = new URL(request.url);
      const route = [active, signIn].find((entry) => entry?.id === url.host);
      if (
        !route ||
        url.username ||
        url.password ||
        !url.pathname.startsWith("/api/") ||
        !["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(
          request.method,
        ) ||
        (route === signIn &&
          (request.headers.has("authorization") ||
            !SIGN_IN_REQUESTS.has(`${request.method} ${url.pathname}`))) ||
        url.searchParams.has("local_profile_id") ||
        request.headers.has("x-noquitlingo-local-profile-id")
      )
        return Response.error();

      // Bearer/refresh proofs belong to the account, not Chromium's cookie jar.
      // Use Chromium's native TLS and proxy handling and stream both directions.
      const headers = new Headers();
      for (const name of API_HEADERS) {
        const value = request.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      const init = {
        method: request.method,
        headers,
        body: request.body,
        duplex: "half",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: request.signal,
      } as const;
      try {
        const target = `${route.base}${url.pathname}${url.search}`;
        const response = await net.fetch(target, init);
        // Electron's protocol bridge defaults a missing MIME to text/plain.
        // A bodyless 304 may omit it, but managed covers are always WebP.
        if (
          response.status === 304 &&
          !response.headers.has("Content-Type") &&
          isManagedCoverDeliveryUrl(target, route.base)
        ) {
          const responseHeaders = new Headers(response.headers);
          responseHeaders.set("Content-Type", "image/webp");
          return new Response(null, {
            status: response.status,
            statusText: response.statusText,
            headers: responseHeaders,
          });
        }
        return response;
      } catch {
        return Response.error();
      }
    });

    // Match the native mobile WebSocket origin convention. Never change
    // the Origin of ordinary Web requests or third-party voice providers.
    requests.onBeforeSendHeaders(
      { urls: ["ws://*/*", "wss://*/*"] },
      (details, done) => {
        const target = new URL(details.url);
        target.protocol = target.protocol === "wss:" ? "https:" : "http:";
        if (
          !active ||
          !target.href.startsWith(`${active.base}/api/`) ||
          target.searchParams.has("local_profile_id") ||
          !trustedFrame(details)
        ) {
          done({});
          return;
        }
        const headers = details.requestHeaders;
        for (const key of Object.keys(headers)) {
          if (key.toLowerCase() === "origin") headers[key] = target.origin;
          if (key.toLowerCase() === "cookie") delete headers[key];
        }
        done({ requestHeaders: headers });
      },
    );
  }

  return { register, disconnect, getActiveBase: () => active?.base };
}
