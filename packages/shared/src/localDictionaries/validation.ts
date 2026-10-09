import type { LocalDictionaryRequest } from "./types";
import { LOCAL_DICTIONARY_LIMITS } from "./types";
const id = (v: unknown) =>
  typeof v === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(v);
const fields: Record<LocalDictionaryRequest["operation"], string[]> = {
  catalog: [],
  link: ["requestId"],
  refresh: ["folderId", "requestId"],
  reconnect: ["folderId", "requestId"],
  cancel: ["requestId"],
  unlink: ["folderId"],
  enabled: ["installationId", "enabled"],
  order: ["installationIds"],
  theme: ["installationId", "themeMode"],
  policy: ["policy"],
  rebuild: ["installationId", "requestId"],
  lookup: ["installationId", "query", "offset", "requestId"],
  document: ["installationId", "revision", "documentId", "requestId"],
  retire: [],
};
/** Privileged boundary: closed union, exact fields, bounded strings and arrays. */
export function validateLocalDictionaryRequest(
  raw: unknown,
): LocalDictionaryRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("invalid-request");
  const value = raw as Record<string, unknown>;
  if (
    typeof value.operation !== "string" ||
    !Object.prototype.hasOwnProperty.call(fields, value.operation)
  )
    throw new Error("invalid-request");
  const expected =
    fields[value.operation as LocalDictionaryRequest["operation"]];
  if (
    Object.keys(value).length !== expected.length + 1 ||
    Object.keys(value).some((k) => k !== "operation" && !expected.includes(k))
  )
    throw new Error("invalid-request");
  for (const key of expected) {
    const v = value[key];
    if (
      [
        "installationId",
        "folderId",
        "requestId",
        "revision",
        "documentId",
      ].includes(key) &&
      !id(v)
    )
      throw new Error("invalid-request");
    if (key === "enabled" && typeof v !== "boolean")
      throw new Error("invalid-request");
    if (key === "themeMode" && v !== "app" && v !== "dictionary")
      throw new Error("invalid-request");
    if (key === "policy" && v !== "local-only" && v !== "selected-online")
      throw new Error("invalid-request");
    if (
      key === "offset" &&
      (!Number.isSafeInteger(v) ||
        (v as number) < 0 ||
        (v as number) > 1_000_000)
    )
      throw new Error("invalid-request");
    if (
      key === "query" &&
      (typeof v !== "string" ||
        !v.trim() ||
        v.includes("\0") ||
        new TextEncoder().encode(v).length > LOCAL_DICTIONARY_LIMITS.queryBytes)
    )
      throw new Error("invalid-request");
    if (
      key === "installationIds" &&
      (!Array.isArray(v) ||
        v.length > LOCAL_DICTIONARY_LIMITS.sources ||
        v.some((n) => !id(n)) ||
        new Set(v).size !== v.length)
    )
      throw new Error("invalid-request");
  }
  return raw as LocalDictionaryRequest;
}
