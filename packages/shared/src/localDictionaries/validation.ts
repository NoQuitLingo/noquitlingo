import type { LocalDictionaryRequest } from "./types";
import { LOCAL_DICTIONARY_LIMITS } from "./types";
import {
  isDictionaryResourcePath,
  validateDictionaryResourceAssignments,
} from "./resources";
import {
  canonicalDictionaryLogicalPath,
  validatePreparedDictionaryDocument,
  validateResolvedDictionaryTheme,
} from "./presentation/policy";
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
  "resources-list": ["installationId", "directory", "offset", "requestId"],
  "resources-assign": [
    "installationId",
    "grantRevision",
    "assignments",
    "requestId",
  ],
  lookup: ["installationId", "query", "offset", "requestId"],
  document: ["installationId", "revision", "documentId", "requestId"],
  retire: [],
  "presentation-begin": [
    "installationId",
    "revision",
    "documentId",
    "requestId",
  ],
  "presentation-stylesheet": [
    "presentationId",
    "capability",
    "path",
    "requestId",
  ],
  "presentation-publish": [
    "presentationId",
    "capability",
    "prepared",
    "theme",
    "requestId",
  ],
  "presentation-theme": ["presentationId", "capability", "theme"],
  "presentation-action": ["presentationId", "capability", "linkId"],
  "presentation-close": ["presentationId", "capability"],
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
        "grantRevision",
        "folderId",
        "requestId",
        "revision",
        "documentId",
        "presentationId",
        "capability",
        "linkId",
      ].includes(key) &&
      !id(v)
    )
      throw new Error("invalid-request");
    if (key === "capability" && (typeof v !== "string" || v.length < 32))
      throw new Error("invalid-request");
    if (
      key === "path" &&
      (typeof v !== "string" ||
        canonicalDictionaryLogicalPath(v) !== v ||
        !v.toLowerCase().endsWith(".css"))
    )
      throw new Error("invalid-request");
    if (key === "assignments") validateDictionaryResourceAssignments(v);
    if (key === "directory" && !isDictionaryResourcePath(v, true))
      throw new Error("invalid-request");
    if (key === "prepared") validatePreparedDictionaryDocument(v);
    if (key === "theme")
      validateResolvedDictionaryTheme(
        v as Parameters<typeof validateResolvedDictionaryTheme>[0],
      );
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
