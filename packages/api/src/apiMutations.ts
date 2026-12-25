/** An endpoint-projected server confirmation, never a raw response body. */
export interface ContentProgressConfirmation {
  readonly anchor: {
    readonly kind: "sentence" | "page";
    readonly index: number;
  };
  readonly updatedAt: string;
  readonly isCompleted?: true;
}

/** Read-model notifications, not analytics. Never include a body, query or token. */
export interface ApiMutation {
  readonly scope: string;
  readonly method: "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  /** Allowlisted identity supplied by the progress endpoint owner. */
  readonly contentProgress?: {
    readonly sourceType: string;
    readonly sourceId: string;
    readonly documentRevision?: string | null;
    readonly accepted?: ContentProgressConfirmation;
  };
}

const listeners = new Set<(event: ApiMutation) => void>();
export function subscribeApiMutations(
  listener: (event: ApiMutation) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function confirmedProgress(
  identity: NonNullable<ApiMutation["contentProgress"]>,
  value: unknown,
  attestsRequestRevision: boolean,
): ContentProgressConfirmation | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Record<string, unknown>;
  const anchor = row.anchor as { kind?: unknown; index?: unknown } | null;
  if (
    !identity.documentRevision ||
    (row.document_revision !== identity.documentRevision &&
      !(row.document_revision == null && attestsRequestRevision)) ||
    row.source_type !== identity.sourceType ||
    row.source_id !== identity.sourceId ||
    !anchor ||
    !["sentence", "page"].includes(String(anchor.kind)) ||
    !Number.isSafeInteger(anchor.index) ||
    Number(anchor.index) < 0 ||
    typeof row.updated_at !== "string" ||
    !Number.isFinite(Date.parse(row.updated_at))
  )
    return;
  return Object.freeze({
    anchor: Object.freeze({
      kind: anchor.kind as "sentence" | "page",
      index: Number(anchor.index),
    }),
    updatedAt: row.updated_at,
    ...(row.is_completed === true ? { isCompleted: true as const } : {}),
  });
}

/** Also used by streaming/job owners, but only after their completion event. */
export function publishApiMutation(
  scope: string | null,
  method: string,
  url: string,
  contentProgress?: ApiMutation["contentProgress"],
  confirmation?: unknown,
): void {
  if (
    !scope ||
    !["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase())
  )
    return;
  let path: string;
  try {
    path = new URL(url, "http://noquitlingo.local").pathname;
  } catch {
    return;
  }
  // Reading replay validates the submitted document/content versions before
  // committing, including idempotent retries. Its response may omit that revision.
  const accepted = contentProgress
    ? confirmedProgress(
        contentProgress,
        confirmation,
        method.toUpperCase() === "POST" &&
          path === "/api/content/progress/replay",
      )
    : undefined;
  const progress =
    contentProgress &&
    /^(?:PUT \/api\/content\/progress|POST \/api\/content\/progress\/(?:completion|replay|sync))$/.test(
      `${method.toUpperCase()} ${path}`,
    )
      ? Object.freeze({
          sourceType: contentProgress.sourceType,
          sourceId: contentProgress.sourceId,
          documentRevision: contentProgress.documentRevision ?? null,
          ...(accepted ? { accepted } : {}),
        })
      : undefined;
  const event: ApiMutation = Object.freeze({
    scope,
    method: method.toUpperCase() as ApiMutation["method"],
    path,
    ...(progress ? { contentProgress: progress } : {}),
  });
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      /* Read-cache failures must not fail a committed mutation. */
    }
  }
}
