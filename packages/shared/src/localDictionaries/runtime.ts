import type { LocalDictionaryErrorCode } from "./types";
import {
  safeId,
  validateResolvedDictionaryTheme,
  type ResolvedDictionaryTheme,
} from "./presentation/policy";

/** Trusted popup -> native host only. Publisher content has no access to this port. */
export type DictionaryRuntimeBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export type DictionaryRuntimeRequest =
  | {
      operation: "open";
      viewId: string;
      installationId: string;
      revision: string;
      documentId: string;
      theme: ResolvedDictionaryTheme;
      bounds: DictionaryRuntimeBounds;
    }
  | { operation: "layout"; viewId: string; bounds: DictionaryRuntimeBounds }
  | { operation: "close"; viewId: string };
export type DictionaryRuntimeResponse =
  { status: "ok" } | { status: "error"; code: LocalDictionaryErrorCode };
export type DictionaryRuntimeEvent =
  | { viewId: string; type: "retired" }
  | { viewId: string; type: "failed"; code: LocalDictionaryErrorCode }
  | { viewId: string; type: "entry"; term: string };
export interface DictionaryRuntimePort {
  available: boolean;
  request(
    request: DictionaryRuntimeRequest,
  ): Promise<DictionaryRuntimeResponse>;
  subscribe(listener: (event: DictionaryRuntimeEvent) => void): () => void;
}
export function validateDictionaryRuntimeRequest(
  raw: unknown,
): DictionaryRuntimeRequest {
  const r = raw as DictionaryRuntimeRequest;
  const invalid = () => {
    throw new Error("invalid-request");
  };
  if (!r || typeof r !== "object" || Array.isArray(r) || !safeId(r.viewId))
    return invalid();
  const fields =
    r.operation === "open"
      ? [
          "operation",
          "viewId",
          "installationId",
          "revision",
          "documentId",
          "theme",
          "bounds",
        ]
      : r.operation === "layout"
        ? ["operation", "viewId", "bounds"]
        : r.operation === "close"
          ? ["operation", "viewId"]
          : [];
  if (!fields.length || Object.keys(r).sort().join() !== fields.sort().join())
    return invalid();
  if (r.operation === "open") {
    if (![r.installationId, r.revision, r.documentId].every(safeId))
      return invalid();
    validateResolvedDictionaryTheme(r.theme);
  }
  if (r.operation !== "close") {
    const b = r.bounds;
    if (
      !b ||
      Object.keys(b).sort().join() !== "height,width,x,y" ||
      Object.values(b).some(
        (value) =>
          typeof value !== "number" ||
          !Number.isFinite(value) ||
          value < 0 ||
          value > 16384,
      )
    )
      return invalid();
  }
  return r;
}
