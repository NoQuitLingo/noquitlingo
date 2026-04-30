export type WebResumeAnchor =
  | { kind: "sentence"; index: number }
  | { kind: "page"; index: number };

function toNonNegativeInteger(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  const normalized = Math.floor(value);
  return normalized >= 0 ? normalized : null;
}

export function getWebResumeAnchor(
  metadata?: Record<string, unknown> | null,
): WebResumeAnchor | null {
  const anchor = metadata?.resume_anchor;
  if (!anchor || typeof anchor !== "object") {
    return null;
  }

  const record = anchor as Record<string, unknown>;
  const index = toNonNegativeInteger(record.index);
  if (index === null) {
    return null;
  }

  if (record.kind === "sentence") {
    return { kind: "sentence", index };
  }
  if (record.kind === "page") {
    return { kind: "page", index };
  }

  return null;
}

export function getWebResumeSentenceIndex(
  metadata?: Record<string, unknown> | null,
): number | null {
  const anchor = getWebResumeAnchor(metadata);
  return anchor?.kind === "sentence" ? anchor.index : null;
}

export function getWebResumePageIndex(
  metadata?: Record<string, unknown> | null,
): number | null {
  const anchor = getWebResumeAnchor(metadata);
  return anchor?.kind === "page" ? anchor.index : null;
}
