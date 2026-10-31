import { apiGet, apiPost } from "../auth";
import type { components } from "../schema";

export type UsageSnapshot = components["schemas"]["UsageSnapshotSchema"];
export type UsageOperation = components["schemas"]["UsageOperationSchema"];
export type UsageOperationCancel =
  components["schemas"]["UsageOperationCancelSchema"];

export const usageApi = {
  getSnapshot(options?: RequestInit): Promise<UsageSnapshot> {
    return apiGet<UsageSnapshot>("/api/usage", options);
  },

  getOperation(
    operationId: string,
    options?: RequestInit,
  ): Promise<UsageOperation> {
    return apiGet<UsageOperation>(
      `/api/usage/operations/${encodeURIComponent(operationId)}`,
      options,
    );
  },

  cancelOperation(
    operationId: string,
    options?: RequestInit,
  ): Promise<UsageOperationCancel> {
    return apiPost<UsageOperationCancel>(
      `/api/usage/operations/${encodeURIComponent(operationId)}/cancel`,
      undefined,
      options,
    );
  },
};
