import { apiGet, apiPost } from "../auth";

export interface AnalyticsEventInput {
  event_name: string;
  module: string;
  action: string;
  source: string;
  source_type?: string;
  content_id?: string;
  session_id?: string;
  duration_ms?: number;
  position_seconds?: number;
  count?: number;
  success?: boolean;
  error_code?: string;
  event_version?: number;
  client_event_id?: string;
  dedupe_key: string;
  attributes?: Record<string, unknown>;
  occurred_at: string;
}

export interface AnalyticsBatchRequest {
  events: AnalyticsEventInput[];
}

export interface AnalyticsBatchResponse {
  accepted: number;
  deduped: number;
  rejected: number;
  errors: string[];
}

export interface AnalyticsEventRecord extends AnalyticsEventInput {
  id: number;
  received_at: string;
}

export interface AnalyticsEventsListResponse {
  items: AnalyticsEventRecord[];
  total: number;
  limit: number;
  offset: number;
}

export interface UserActivityBasicStats {
  total_events: number;
  module_counts: Record<string, number>;
  active_days: number;
}

export const analyticsApi = {
  async batchEvents(
    payload: AnalyticsBatchRequest,
    options?: { signal?: AbortSignal },
  ): Promise<AnalyticsBatchResponse> {
    const changesPerformance = payload.events.some(
      (event) => event.event_name === "review_active_delta",
    );
    return apiPost("/api/analytics/events/batch", payload, {
      signal: options?.signal,
      mutationNotification: changesPerformance ? "auto" : "none",
    });
  },

  async getEvents(params?: {
    limit?: number;
    offset?: number;
    module?: string;
    event_name?: string;
    start_at?: string;
    end_at?: string;
  }): Promise<AnalyticsEventsListResponse> {
    const query = new URLSearchParams();
    if (typeof params?.limit === "number") {
      query.set("limit", String(params.limit));
    }
    if (typeof params?.offset === "number") {
      query.set("offset", String(params.offset));
    }
    if (params?.module) {
      query.set("module", params.module);
    }
    if (params?.event_name) {
      query.set("event_name", params.event_name);
    }
    if (params?.start_at) {
      query.set("start_at", params.start_at);
    }
    if (params?.end_at) {
      query.set("end_at", params.end_at);
    }

    const queryString = query.toString();
    const path = queryString
      ? `/api/analytics/events?${queryString}`
      : "/api/analytics/events";
    return apiGet(path);
  },

  async getBasicStats(days: number = 14): Promise<UserActivityBasicStats> {
    return apiGet(`/api/analytics/stats/basic?days=${days}`);
  },
};
