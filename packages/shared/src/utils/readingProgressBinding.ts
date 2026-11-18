import { createCacheScope } from "../clientCache/identity";

/** Immutable storage identity plus the API runtime's ABA-safe request fence. */
export interface ReadingProgressBinding {
  scope: string;
  pendingPrefix: string;
  isCurrent: () => boolean;
  pendingKey: (sourceType: string, sourceId: string) => string;
}

export function createReadingProgressBinding(
  scope: string,
  isCurrent: () => boolean,
): ReadingProgressBinding {
  const value: unknown = JSON.parse(scope);
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    typeof value[0] !== "string" ||
    typeof value[1] !== "string" ||
    createCacheScope(value[0], value[1]) !== scope
  )
    throw new Error("Invalid reading progress identity");
  const [backend, accountId] = value as [string, string];
  const prefix = `lumoralingo:content-progress-pending:v1:${encodeURIComponent(accountId)}:${encodeURIComponent(backend)}`;
  return Object.freeze({
    scope,
    pendingPrefix: `${prefix}:`,
    isCurrent,
    pendingKey: (sourceType: string, sourceId: string) =>
      `${prefix}:${encodeURIComponent(sourceType || "-")}:${encodeURIComponent(sourceId || "-")}`,
  });
}
