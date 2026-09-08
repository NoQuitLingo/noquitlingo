export type CacheReadErrorCode =
  | "unavailable"
  | "unauthorized"
  | "forbidden"
  | "not-found"
  | "invalid-response"
  | "revision-changed"
  | "obsolete";

/** Fixed technical codes; UI maps these to localized product copy. */
export class CacheReadError extends Error {
  constructor(public readonly code: CacheReadErrorCode) {
    super(`Client read: ${code}`);
    this.name = "CacheReadError";
  }
}

export function cacheReadErrorForStatus(status: number): CacheReadError {
  return new CacheReadError(
    status === 401
      ? "unauthorized"
      : status === 403
        ? "forbidden"
        : status === 404 || status === 410
          ? "not-found"
          : status === 409
            ? "revision-changed"
            : "unavailable",
  );
}
