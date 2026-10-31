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
  };
}

const listeners = new Set<(event: ApiMutation) => void>();
export function subscribeApiMutations(
  listener: (event: ApiMutation) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Also used by streaming/job owners, but only after their completion event. */
export function publishApiMutation(
  scope: string | null,
  method: string,
  url: string,
  contentProgress?: ApiMutation["contentProgress"],
): void {
  if (
    !scope ||
    !["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase())
  )
    return;
  let path: string;
  try {
    path = new URL(url, "http://lumoralingo.local").pathname;
  } catch {
    return;
  }
  const progress =
    contentProgress &&
    /^(?:PUT \/api\/content\/progress|POST \/api\/content\/progress\/(?:replay|sync))$/.test(
      `${method.toUpperCase()} ${path}`,
    )
      ? Object.freeze({
          sourceType: contentProgress.sourceType,
          sourceId: contentProgress.sourceId,
          documentRevision: contentProgress.documentRevision ?? null,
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
