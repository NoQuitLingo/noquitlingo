/**
 * useAUITransport - Unified transport abstraction for AUI streaming
 *
 * Manages WebSocket connections for AUI streaming.
 * Handles React StrictMode double-mount by checking connection instance identity.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { getAccessToken } from "../api/auth";
import { resolveApiUrl, resolveWsUrl } from "../utils/backendEndpoint";
import { reportWebActionFailure } from "../utils/actionFailureReporting";

interface UseAUITransportConfig {
  url: string;
  onMessage?: (data: unknown) => void;
  onError?: (error: string) => void;
  onComplete?: () => void;
  params?: Record<string, unknown>;
}

interface ParsedWebSocketTarget {
  url: string;
  extractedParams: Record<string, unknown>;
}

interface AUIMessage {
  type?: string;
  [key: string]: unknown;
}

export function useAUITransport({
  url,
  onMessage,
  onError,
  onComplete,
  params = {},
}: UseAUITransportConfig) {
  const { t } = useI18n();
  const [isConnected, setIsConnected] = useState(false);

  const connectionRef = useRef<WebSocket | null>(null);
  const isMountedRef = useRef(false);

  const retryCountRef = useRef(0);
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isIntentionalDisconnectRef = useRef(false);

  const configRef = useRef({ url, params });
  const callbacksRef = useRef({ onMessage, onError, onComplete });

  useEffect(() => {
    configRef.current = { url, params };
  });

  useEffect(() => {
    callbacksRef.current = { onMessage, onError, onComplete };
  });

  const getWebSocketUrl = useCallback(
    (inputUrl: string): ParsedWebSocketTarget => {
      let streamType = inputUrl;

      if (inputUrl.includes("/")) {
        const wsMatch = inputUrl.match(/\/api\/aui\/ws\/([^?]+)/);
        const streamMatch = inputUrl.match(/\/api\/aui\/stream\/([^?]+)/);
        const demoMatch = inputUrl.match(/\/api\/aui\/demo\/stream\/([^?]+)/);

        if (wsMatch) streamType = wsMatch[1];
        else if (streamMatch) streamType = streamMatch[1];
        else if (demoMatch) streamType = demoMatch[1];
      }

      const urlParams: Record<string, unknown> = {};
      try {
        const parsedUrl = new URL(inputUrl, resolveApiUrl("/"));
        for (const [key, value] of parsedUrl.searchParams.entries()) {
          if (value === "true") urlParams[key] = true;
          else if (value === "false") urlParams[key] = false;
          else if (!Number.isNaN(Number(value)) && value !== "") {
            urlParams[key] = Number(value);
          } else {
            urlParams[key] = value;
          }

          if (key === "words" && typeof urlParams[key] === "string") {
            urlParams[key] = (urlParams[key] as string)
              .split(",")
              .map((item) => item.trim());
          }
        }
      } catch {
        // ignore
      }

      return {
        url: resolveWsUrl(`/api/aui/ws/${streamType}`),
        extractedParams: urlParams,
      };
    },
    [],
  );

  const connectWebSocketRef = useRef<(() => void) | null>(null);

  const connectWebSocket = useCallback(() => {
    connectWebSocketRef.current?.();
  }, []);

  const connectImpl = useCallback(async () => {
    if (retryTimeoutRef.current) {
      clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
    }

    if (connectionRef.current || !isMountedRef.current) return;

    const { url: currentUrl, params: currentParams } = configRef.current;
    if (!currentUrl) return;

    const { url: wsUrl, extractedParams } = getWebSocketUrl(currentUrl);
    const token = await getAccessToken().catch(() => null);
    const parsedWsUrl = new URL(wsUrl);
    if (token) {
      parsedWsUrl.searchParams.set("token", token);
    }
    const mergedParams = { ...extractedParams, ...currentParams };

    try {
      const ws = new WebSocket(parsedWsUrl.toString());
      connectionRef.current = ws;

      const thisConnection = ws;
      isIntentionalDisconnectRef.current = false;

      ws.onopen = () => {
        if (connectionRef.current !== thisConnection || !isMountedRef.current) {
          ws.close();
          return;
        }

        setIsConnected(true);
        retryCountRef.current = 0;

        if (Object.keys(mergedParams).length > 0) {
          ws.send(JSON.stringify({ type: "params", data: mergedParams }));
        }
      };

      ws.onmessage = (event) => {
        if (connectionRef.current !== thisConnection || !isMountedRef.current)
          return;

        try {
          const data = JSON.parse(event.data) as AUIMessage;
          callbacksRef.current.onMessage?.(data);

          if (data.type === "aui_stream_end" || data.type === "aui_error") {
            isIntentionalDisconnectRef.current = true;
            ws.close();

            if (connectionRef.current === thisConnection) {
              connectionRef.current = null;
              setIsConnected(false);
            }

            callbacksRef.current.onComplete?.();
          }
        } catch {
          // ignore parse errors
        }
      };

      ws.onerror = () => {
        if (connectionRef.current !== thisConnection) return;
        reportWebActionFailure(
          {
            code: "aui_websocket_error",
            message: "aui_websocket_connection_failed",
          },
          { operation: "aui.transport.socket" },
        );
      };

      ws.onclose = (event) => {
        if (connectionRef.current !== thisConnection || !isMountedRef.current)
          return;

        setIsConnected(false);
        connectionRef.current = null;

        if (isIntentionalDisconnectRef.current || event.code === 1000) {
          return;
        }

        const maxRetries = 5;
        if (retryCountRef.current < maxRetries) {
          const delay = 2 ** retryCountRef.current * 1000;
          reportWebActionFailure(
            {
              code: `aui_websocket_disconnected_${event.code}`,
              message: "aui_websocket_connection_failed",
            },
            {
              operation: "aui.transport.reconnect",
              severity: "warning",
            },
          );

          retryTimeoutRef.current = setTimeout(() => {
            retryCountRef.current += 1;
            connectWebSocket();
          }, delay);
        } else {
          reportWebActionFailure(
            {
              code: "aui_websocket_retry_exhausted",
              message: "aui_websocket_connection_failed",
            },
            { operation: "aui.transport.reconnect" },
          );
          callbacksRef.current.onError?.(t("aui:stream.connectionError"));
          callbacksRef.current.onComplete?.();
        }
      };
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "aui.transport.create_socket",
      });
      callbacksRef.current.onError?.(t("aui:stream.connectionError"));
    }
  }, [connectWebSocket, getWebSocketUrl, t]);

  useLayoutEffect(() => {
    connectWebSocketRef.current = connectImpl;
  }, [connectImpl]);

  const connect = useCallback(() => {
    connectWebSocket();
  }, [connectWebSocket]);

  const disconnect = useCallback(() => {
    isIntentionalDisconnectRef.current = true;

    if (retryTimeoutRef.current) {
      clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
    }

    if (connectionRef.current) {
      connectionRef.current.close();
      connectionRef.current = null;
      setIsConnected(false);
    }
  }, []);

  const send = useCallback((data: unknown) => {
    if (
      connectionRef.current &&
      connectionRef.current.readyState === WebSocket.OPEN
    ) {
      connectionRef.current.send(JSON.stringify(data));
      return true;
    }
    return false;
  }, []);

  useLayoutEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
      if (retryTimeoutRef.current) clearTimeout(retryTimeoutRef.current);
      if (connectionRef.current) {
        connectionRef.current.close();
        connectionRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        if (
          configRef.current.url &&
          !connectionRef.current &&
          !isIntentionalDisconnectRef.current
        ) {
          retryCountRef.current = 0;
          connect();
        }
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [connect]);

  return {
    connect,
    disconnect,
    send,
    isConnected,
    transport: "websocket" as const,
  };
}

export default useAUITransport;
