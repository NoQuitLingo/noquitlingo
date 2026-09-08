/** Read-model notifications, not analytics. Never include a body, query or token. */
export interface ApiMutation {
  readonly scope: string;
  readonly method: "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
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
  const event: ApiMutation = Object.freeze({
    scope,
    method: method.toUpperCase() as ApiMutation["method"],
    path,
  });
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      /* Read-cache failures must not fail a committed mutation. */
    }
  }
}
