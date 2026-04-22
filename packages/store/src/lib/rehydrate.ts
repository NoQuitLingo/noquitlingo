/**
 * Compatibility no-op for legacy mobile bootstrap code.
 *
 * Persisted stores now wait for the real storage adapter instead of
 * hydrating once against a broken default adapter and then re-running.
 */
export function rehydratePersistedStores() {
  console.log("[Store] rehydratePersistedStores is a no-op with deferred storage adapters");
}
