import { useEffect } from "react";
import { useClientReadModel } from "@lumoralingo/shared";
import type { CacheResource } from "@lumoralingo/shared/client-cache";
import { getWebClientCache } from "../lib/webClientCache";

export function useWebClientReadModel<T>(
  resource: CacheResource<T>,
  enabled = true,
) {
  const model = useClientReadModel(getWebClientCache(), resource, enabled);
  const { revalidate } = model.actions;
  useEffect(() => {
    let last = 0;
    const refresh = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 30_000)
        return;
      last = Date.now();
      void revalidate();
    };
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [revalidate]);
  return model;
}
