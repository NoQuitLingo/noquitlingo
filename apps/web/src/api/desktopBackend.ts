import {
  AuthRuntimeChangedError,
  authService,
  type BackendFetch,
} from "@noquitlingo/api";
import type { DesktopApi } from "../utils/desktopBridge";
import { getRuntimeOrigin } from "../utils/runtimeOrigin";

// Keep real HTTP URLs for account identity, caches and provider callbacks.
// Only the final fetch uses a document-scoped native route.
export function createDesktopBackendTransport(
  bind: NonNullable<DesktopApi["bindBackend"]>,
) {
  const rendererOrigin = getRuntimeOrigin();
  function open(slot: "active" | "sign-in", base: string) {
    const pending = bind(slot, base).catch(() => null);
    return { base, pending };
  }
  let active: ReturnType<typeof open> | undefined;
  let signIn: ReturnType<typeof open> | undefined;

  function select(base: string | null, accountChanged: boolean) {
    const remote = base && new URL(base).origin !== rendererOrigin;
    if (remote && active?.base === base && !accountChanged) return;
    if (!remote && !active && !signIn) return;
    signIn = undefined;
    active = remote ? open("active", base) : undefined;
    if (!remote) void bind("active", null).catch(() => {});
  }

  const send: BackendFetch = async (url, options, signInOrigin) => {
    const base = signInOrigin ?? active?.base;
    if (!base || base === rendererOrigin) return fetch(url, options);
    // Do not fall back to a credentialed browser request for a stale destination.
    if (!url.startsWith(`${base}/api/`)) throw new AuthRuntimeChangedError();
    if (signInOrigin && signIn?.base !== base) signIn = open("sign-in", base);
    const route = signInOrigin ? signIn : active;
    const current = authService.captureRuntimeGuard();
    const address = await route?.pending;
    if (route !== (signInOrigin ? signIn : active) || !current())
      throw new AuthRuntimeChangedError();
    if (!address) throw new TypeError("Desktop backend unavailable");
    return fetch(address + url.slice(base.length), {
      ...options,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  };

  return { select, fetch: send };
}
