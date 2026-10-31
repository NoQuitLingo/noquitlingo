import { apiGet, apiPost } from "../auth";
import type { components } from "../schema";

export type UsageOperation = components["schemas"]["UsageOperationSchema"];
export type UsageOperationCancel =
  components["schemas"]["UsageOperationCancelSchema"];

export const usageApi = {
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
