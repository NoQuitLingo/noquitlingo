import {
  type ContentActivityRequest,
  type ContentProgressRequest,
  type ContentProgressResponse,
} from "@lumoralingo/api";
import { apiGet, apiPost, apiPut } from "../api/auth";
import type { DesktopSettingsSnapshot } from "./desktopBridge";

type ProgressApiClient = {
  post: (
    path: string,
    payload: Record<string, unknown>,
    options?: RequestInit,
  ) => Promise<unknown>;
  put: (
    path: string,
    payload: Record<string, unknown>,
    options?: RequestInit,
  ) => Promise<unknown>;
};

function isContentProgressPath(path: string): boolean {
  return path === "/api/content/progress";
}

function isContentActivityPath(path: string): boolean {
  return path === "/api/content/activity";
}

export async function shouldUseDesktopLocalContentProgress(
  settings?: DesktopSettingsSnapshot | null,
): Promise<boolean> {
  void settings;
  return false;
}

export const contentProgressAdapter = {
  async getProgress(
    sourceType: string,
    sourceId: string,
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<ContentProgressResponse> {
    void settings;
    return apiGet(
      `/api/content/progress?source_type=${encodeURIComponent(sourceType)}&source_id=${encodeURIComponent(sourceId)}`,
    ) as Promise<ContentProgressResponse>;
  },

  async putProgress(
    request: ContentProgressRequest,
    settings?: DesktopSettingsSnapshot | null,
    options?: RequestInit,
  ): Promise<ContentProgressResponse> {
    void settings;
    return apiPut(
      "/api/content/progress",
      request,
      ...(options ? [options] : []),
    ) as Promise<ContentProgressResponse>;
  },

  async postActivity(
    request: ContentActivityRequest,
    settings?: DesktopSettingsSnapshot | null,
    options?: RequestInit,
  ): Promise<{ status: "ok" | "error" }> {
    void settings;
    return apiPost(
      "/api/content/activity",
      request,
      ...(options ? [options] : []),
    ) as Promise<{ status: "ok" | "error" }>;
  },
};

export function createContentProgressApiClient(
  fallback: ProgressApiClient,
  settings?: DesktopSettingsSnapshot | null,
): ProgressApiClient {
  return {
    async put(path, payload, options) {
      if (isContentProgressPath(path)) {
        return contentProgressAdapter.putProgress(
          payload as unknown as ContentProgressRequest,
          settings,
          ...(options ? [options] : []),
        );
      }
      return fallback.put(path, payload, ...(options ? [options] : []));
    },
    async post(path, payload, options) {
      if (isContentActivityPath(path)) {
        return contentProgressAdapter.postActivity(
          payload as unknown as ContentActivityRequest,
          settings,
          ...(options ? [options] : []),
        );
      }
      return fallback.post(path, payload, ...(options ? [options] : []));
    },
  };
}
