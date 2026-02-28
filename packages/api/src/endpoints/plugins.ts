import { apiGet, apiPost } from "../auth";

export interface PluginDiscoverItem {
  plugin_key: string;
  name: string;
  description?: string;
  repo?: string;
  is_official?: boolean;
  capabilities?: string[];
  latest_release?: {
    version: string;
    distribution?: string;
  };
  installed_version?: string;
}

export interface SourceInstance {
  id: string;
  plugin_key: string;
  plugin_version_pinned: string;
  display_name: string;
  status: "draft" | "testing" | "active" | "degraded" | "disabled";
  health?: Record<string, unknown>;
  sync_policy?: Record<string, unknown>;
}

export const pluginApi = {
  async discover() {
    return apiGet("/api/plugins/discover") as Promise<{
      version: number;
      plugins: PluginDiscoverItem[];
    }>;
  },

  async install(plugin_key: string, version?: string) {
    return apiPost("/api/plugins/install", {
      plugin_key,
      version,
    }) as Promise<{ plugin_key: string; installed_version: string }>;
  },

  async listInstalled() {
    return apiGet("/api/plugins/installed") as Promise<{
      items: Array<Record<string, unknown>>;
    }>;
  },

  async listSources() {
    return apiGet("/api/sources") as Promise<{ items: SourceInstance[] }>;
  },

  async createSource(payload: {
    plugin_key: string;
    display_name: string;
    config: Record<string, unknown>;
    plugin_version?: string;
    sync_policy?: Record<string, unknown>;
  }) {
    return apiPost("/api/sources", payload) as Promise<SourceInstance>;
  },

  async testSource(sourceId: string) {
    return apiPost(`/api/sources/${encodeURIComponent(sourceId)}/test`, {});
  },

  async activateSource(sourceId: string) {
    return apiPost(`/api/sources/${encodeURIComponent(sourceId)}/activate`, {});
  },

  async disableSource(sourceId: string) {
    return apiPost(`/api/sources/${encodeURIComponent(sourceId)}/disable`, {});
  },

  async syncSource(sourceId: string) {
    return apiPost(`/api/sources/${encodeURIComponent(sourceId)}/sync`, {});
  },

  async listCollections(sourceId: string) {
    return apiGet(
      `/api/sources/${encodeURIComponent(sourceId)}/collections`,
    ) as Promise<{ collections: Array<Record<string, unknown>> }>;
  },

  async listItems(sourceId: string, collectionId?: string) {
    const suffix = collectionId
      ? `?collection_id=${encodeURIComponent(collectionId)}`
      : "";
    return apiGet(
      `/api/sources/${encodeURIComponent(sourceId)}/items${suffix}`,
    ) as Promise<{ items: Array<Record<string, unknown>> }>;
  },

  async resolve(sourceId: string, payload: Record<string, unknown>) {
    return apiPost(
      `/api/sources/${encodeURIComponent(sourceId)}/resolve`,
      payload,
    ) as Promise<{ bundle: Record<string, unknown> }>;
  },
};
