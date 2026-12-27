import { useClientReadModel } from "@noquitlingo/shared";
import type { CacheResource } from "@noquitlingo/shared/client-cache";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../lib/webClientCache";

export function useWebClientReadModel<T>(
  resource: CacheResource<T>,
  enabled = true,
) {
  return useClientReadModel(
    getWebClientCache(),
    resource,
    enabled,
    getWebClientReadQueryClient(),
  );
}
