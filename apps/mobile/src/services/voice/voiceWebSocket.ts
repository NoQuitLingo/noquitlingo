import { authService } from "@noquitlingo/api";
import { createBackendResolver } from "@noquitlingo/shared";

import { getApiBaseUrl } from "../../lib/platform-init";

export class MobileVoiceAuthenticationError extends Error {
  readonly code = "unauthorized";

  constructor(message = "Authentication is required.") {
    super(message);
    this.name = "MobileVoiceAuthenticationError";
  }
}

export async function resolveAuthenticatedVoiceWebSocketUrl(
  path: string,
): Promise<string> {
  let token = await authService.getAccessToken();
  if (!token?.trim()) {
    throw new MobileVoiceAuthenticationError();
  }

  if (await authService.isTokenExpired()) {
    try {
      await authService.refreshAccessToken();
      token = await authService.getAccessToken();
    } catch {
      throw new MobileVoiceAuthenticationError(
        "Your session expired. Sign in again.",
      );
    }
    if (!token?.trim()) {
      throw new MobileVoiceAuthenticationError(
        "Your session expired. Sign in again.",
      );
    }
  }

  const apiBaseUrl = getApiBaseUrl() || "http://localhost:8000";
  const socketUrl = new URL(
    createBackendResolver(apiBaseUrl).resolveWsUrl(path),
  );
  socketUrl.searchParams.set("token", token);
  return socketUrl.toString();
}

export async function readVoiceBinaryMessage(
  data: unknown,
): Promise<ArrayBuffer | null> {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    return data.buffer.slice(
      data.byteOffset,
      data.byteOffset + data.byteLength,
    ) as ArrayBuffer;
  }
  if (typeof Blob === "undefined" || !(data instanceof Blob)) return null;

  const modernBlob = data as Blob & {
    arrayBuffer?: () => Promise<ArrayBuffer>;
  };
  if (typeof modernBlob.arrayBuffer === "function") {
    return modernBlob.arrayBuffer();
  }
  if (typeof FileReader === "undefined") return null;

  return new Promise<ArrayBuffer | null>((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () =>
      resolve(reader.result instanceof ArrayBuffer ? reader.result : null);
    reader.readAsArrayBuffer(data);
  });
}
