import { useClientReadModel } from "@lumoralingo/shared";
import type { CacheResource } from "@lumoralingo/shared/client-cache";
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
