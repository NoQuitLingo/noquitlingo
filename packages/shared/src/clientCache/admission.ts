/** Live authentication admission, not a storage generation or resource key.
 * A -> null/B -> A retires an owner even if React batches the intermediate scope. */
export interface CacheAdmission {
  readonly scope: string | null;
  readonly epoch: number;
}

export const INITIAL_CACHE_ADMISSION: CacheAdmission = Object.freeze({
  scope: null,
  epoch: 0,
});
