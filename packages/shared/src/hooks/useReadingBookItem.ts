import { useMemo } from "react";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { getLocalDataRuntime } from "../localData/runtime";
import { readingBookLocalResource } from "../localData/features/readingBook";
import { useLocalDataResource } from "./useLocalDataResource";

export function useReadingBookItem({
  cache,
  request,
  itemId,
  filename,
  enabled,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  itemId: string;
  filename?: string;
  enabled: boolean;
}) {
  const runtime = getLocalDataRuntime(cache);
  if (!runtime) throw new Error("Local data unavailable");
  const resource = useMemo(
    () => readingBookLocalResource(request, itemId, filename),
    [request, itemId, filename],
  );
  const result = useLocalDataResource({
    runtime,
    resource,
    enabled: enabled && Boolean(itemId),
  });
  return enabled ? result.data : undefined;
}
