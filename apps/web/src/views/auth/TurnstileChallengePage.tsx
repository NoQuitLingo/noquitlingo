import { useEffect, useRef } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  REGISTRATION_CHALLENGE_ACTION,
  REGISTRATION_CHALLENGE_MESSAGE,
  TURNSTILE_LAYOUT_MESSAGE,
  TURNSTILE_NORMAL_WIDTH,
} from "@noquitlingo/api";
import "./turnstileChallengePage.css";

type TurnstileApi = {
  render: (container: HTMLElement, options: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
type ChallengeWindow = Window & {
  turnstile?: TurnstileApi;
  ReactNativeWebView?: { postMessage: (message: string) => void };
};
let loader: Promise<TurnstileApi> | undefined;

function loadTurnstile(): Promise<TurnstileApi> {
  const target = window as ChallengeWindow;
  if (target.turnstile) return Promise.resolve(target.turnstile);
  if (loader) return loader;
  loader = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src =
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = () => {
      if (target.turnstile) resolve(target.turnstile);
      else reject(new Error("Turnstile unavailable"));
    };
    script.onerror = () => {
      loader = undefined;
      script.remove();
      reject(new Error("Turnstile unavailable"));
    };
    document.head.append(script);
  });
  return loader;
}

/** Standalone HTTPS document for browser frames, Desktop, and native WebViews. */
export default function TurnstileChallengePage() {
  const container = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  const inFrame = window.parent !== window;
  const embedded =
    inFrame || Boolean((window as ChallengeWindow).ReactNativeWebView);

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const sitekey = params.get("sitekey");
    const requestId = params.get("request_id");
    let disposed = false;
    let api: TurnstileApi | undefined;
    let widgetId: string | undefined;
    let widgetGeneration = 0;
    let stopWatching: (() => void) | undefined;
    const post = (payload: Record<string, unknown>) => {
      if (disposed) return;
      const data = { ...payload, requestId };
      const target = window as ChallengeWindow;
      if (target.ReactNativeWebView)
        target.ReactNativeWebView.postMessage(JSON.stringify(data));
      else if (window.parent !== window) window.parent.postMessage(data, "*");
    };
    const send = (status: "token" | "expired" | "error", token?: string) =>
      post({
        type: REGISTRATION_CHALLENGE_MESSAGE,
        status,
        ...(token ? { token } : {}),
      });
    const timeout = window.setTimeout(() => send("error"), 20_000);
    if (
      !sitekey ||
      !/^[A-Za-z0-9_-]{1,256}$/.test(sitekey) ||
      !requestId ||
      requestId.length > 128
    ) {
      window.clearTimeout(timeout);
      send("error");
      return;
    }
    void loadTurnstile()
      .then((loaded) => {
        if (disposed || !container.current) return;
        window.clearTimeout(timeout);
        api = loaded;
        // The document sees the actual iframe or WebView width, not the device width.
        const fitsNormal = window.matchMedia(
          `(min-width: ${TURNSTILE_NORMAL_WIDTH}px)`,
        );
        const host = container.current;
        const renderWidget = () => {
          const generation = ++widgetGeneration;
          const previous = widgetId;
          widgetId = undefined;
          const size = fitsNormal.matches ? "normal" : "compact";
          post({ type: TURNSTILE_LAYOUT_MESSAGE, size });
          const result = (
            status: "token" | "expired" | "error",
            token?: string,
          ) => {
            if (generation === widgetGeneration) send(status, token);
          };
          try {
            if (previous !== undefined) loaded.remove(previous);
            widgetId = loaded.render(host, {
              sitekey,
              action: REGISTRATION_CHALLENGE_ACTION,
              size,
              theme: "auto",
              callback: (token: string) => result("token", token),
              "expired-callback": () => result("expired"),
              "timeout-callback": () => result("expired"),
              "error-callback": () => result("error"),
            });
          } catch {
            result("error");
          }
        };
        renderWidget();
        fitsNormal.addEventListener("change", renderWidget);
        stopWatching = () =>
          fitsNormal.removeEventListener("change", renderWidget);
      })
      .catch(() => {
        window.clearTimeout(timeout);
        send("error");
      });
    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      stopWatching?.();
      if (api && widgetId !== undefined) {
        api.reset(widgetId);
        api.remove(widgetId);
      }
    };
  }, []);
  return (
    <main
      className={`grid min-h-dvh ${inFrame ? "place-items-start" : "place-items-center"} ${embedded ? "" : "bg-surface-card"}`}
      data-bot-check-embed={embedded ? "" : undefined}
      aria-label={t("auth:register.botCheck.label")}
    >
      <div ref={container} className="turnstile-widget-host" />
    </main>
  );
}
