/**
 * Development-only log bridge.
 *
 * The bridge forwards only bounded structured diagnostics. Arbitrary console
 * text, exception messages, stack traces, URLs, paths, and content are never
 * copied into desktop or HTTP logs.
 */

import { resolveApiUrl } from "./backendEndpoint";
import { getRuntimeOrigin } from "./runtimeOrigin";

type ConsoleLevel = "log" | "warn" | "error" | "info" | "debug";
type LogCategory = "lifecycle" | "general";

interface LogPayload {
  level: ConsoleLevel;
  message: string;
  data: Record<string, string | undefined>;
  category: LogCategory;
  timestamp: string;
}

type DiagnosticRecord = Record<string, unknown> & {
  event?: unknown;
};

const originalConsole: Pick<Console, ConsoleLevel> = {
  log: console.log,
  warn: console.warn,
  error: console.error,
  info: console.info,
  debug: console.debug,
};

const DIAGNOSTIC_TOKEN_PATTERN = /[^a-zA-Z0-9_.:-]+/g;

function asRecord(value: unknown): DiagnosticRecord | null {
  return value && typeof value === "object"
    ? (value as DiagnosticRecord)
    : null;
}

function sanitizeDiagnosticToken(
  value: unknown,
  fallback?: string,
): string | undefined {
  if (typeof value !== "string") return fallback;
  const token = value.trim().replace(DIAGNOSTIC_TOKEN_PATTERN, "_");
  return token ? token.slice(0, 120) : fallback;
}

function safeErrorName(value: unknown): string {
  const record = asRecord(value);
  return (
    sanitizeDiagnosticToken(
      value instanceof Error ? value.name : record?.name,
      "Error",
    ) || "Error"
  );
}

function createPayload(
  level: ConsoleLevel,
  message: string,
  category: LogCategory,
  data: Record<string, string | undefined> = {},
): LogPayload {
  return {
    level,
    message,
    data,
    category,
    timestamp: new Date().toISOString(),
  };
}

function getBoundedConsolePayload(
  level: ConsoleLevel,
  message: unknown,
  args: unknown[],
): LogPayload | null {
  if (
    typeof message !== "string" ||
    (message !== "[client.action_failure]" &&
      !message.startsWith("[client.action_failure:"))
  ) {
    return null;
  }

  const diagnostics = asRecord(args[0]);
  if (diagnostics?.event !== "client.action_failure") {
    return null;
  }

  const status = Number(diagnostics.status);
  return createPayload(level, "client.action_failure", "general", {
    operation: sanitizeDiagnosticToken(diagnostics.operation, "unknown"),
    severity: sanitizeDiagnosticToken(diagnostics.severity, "warning"),
    failureCategory: sanitizeDiagnosticToken(diagnostics.category, "unknown"),
    status: Number.isFinite(status) ? String(status) : undefined,
    code: sanitizeDiagnosticToken(diagnostics.code),
    errorName: sanitizeDiagnosticToken(diagnostics.errorName),
    supportCode: sanitizeDiagnosticToken(diagnostics.supportCode),
  });
}

function isLoopbackHost(hostname: string | null): boolean {
  if (!hostname) return false;
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "0.0.0.0"
  );
}

function canUseUnauthenticatedLogIngress(bridgeEndpoint: string): boolean {
  if (typeof window === "undefined") return false;

  try {
    const currentOrigin = getRuntimeOrigin();
    const targetUrl = new URL(bridgeEndpoint, currentOrigin);
    const currentUrl = new URL(currentOrigin);

    if (targetUrl.origin === currentUrl.origin) return true;
    return (
      isLoopbackHost(targetUrl.hostname) && isLoopbackHost(currentUrl.hostname)
    );
  } catch {
    return false;
  }
}

function reportBridgeTransportFailure(
  operation: "desktop_write" | "http_write",
  error: unknown,
): void {
  originalConsole.warn("[LogBridge] Transport unavailable", {
    event: "client.log_bridge_failure",
    operation,
    errorName: safeErrorName(error),
  });
}

function postLogToDesktop(payload: LogPayload): boolean {
  if (typeof window === "undefined") return false;

  const desktopApi = window.noQuitLingoDesktop;
  if (!desktopApi?.writeRendererLog) return false;

  void desktopApi
    .writeRendererLog(payload)
    .catch((error) => reportBridgeTransportFailure("desktop_write", error));
  return true;
}

function postLogPayload(bridgeEndpoint: string, payload: LogPayload) {
  return fetch(bridgeEndpoint, {
    method: "POST",
    keepalive: true,
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

function sendBoundedPayload(payload: LogPayload): void {
  if (postLogToDesktop(payload)) return;

  const bridgeEndpoint = resolveApiUrl("/api/logs");
  if (!canUseUnauthenticatedLogIngress(bridgeEndpoint)) return;

  if (navigator.sendBeacon) {
    const blob = new Blob([JSON.stringify(payload)], {
      type: "application/json",
    });
    navigator.sendBeacon(bridgeEndpoint, blob);
    return;
  }

  void postLogPayload(bridgeEndpoint, payload).catch((error) =>
    reportBridgeTransportFailure("http_write", error),
  );
}

export function initLogBridge() {
  const windowWithFlag = window as Window & {
    __LOG_BRIDGE_INITIALIZED__?: boolean;
  };
  if (windowWithFlag.__LOG_BRIDGE_INITIALIZED__) return;
  windowWithFlag.__LOG_BRIDGE_INITIALIZED__ = true;

  (["log", "warn", "error", "info", "debug"] as ConsoleLevel[]).forEach(
    (level) => {
      console[level] = (...args: unknown[]) => {
        originalConsole[level].apply(console, args);
        const payload = getBoundedConsolePayload(level, args[0], args.slice(1));
        if (payload) sendBoundedPayload(payload);
      };
    },
  );

  window.addEventListener("error", (event) => {
    sendBoundedPayload(
      createPayload("error", "client.unhandled_error", "lifecycle", {
        errorName: safeErrorName(event.error),
      }),
    );
  });

  window.addEventListener("unhandledrejection", (event) => {
    sendBoundedPayload(
      createPayload("error", "client.unhandled_rejection", "lifecycle", {
        errorName: safeErrorName(event.reason),
      }),
    );
  });

  if (import.meta.env.DEV) {
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach((node) => {
          if (!(node instanceof HTMLElement)) return;
          if (
            node.id === "vite-error-overlay" ||
            node.shadowRoot?.querySelector(".message-body")
          ) {
            sendBoundedPayload(
              createPayload("error", "client.build_error", "lifecycle"),
            );
          }
        });
      });
    });
    observer.observe(document.body, { childList: true, subtree: false });

    window.addEventListener("vite:error", (event: Event) => {
      const detail = asRecord(
        (event as CustomEvent<Record<string, unknown>>).detail,
      );
      sendBoundedPayload(
        createPayload("error", "client.build_error", "lifecycle", {
          errorName: safeErrorName(detail?.error),
        }),
      );
    });
  }

  sendBoundedPayload(
    createPayload("info", "client.log_bridge_initialized", "lifecycle"),
  );
}
