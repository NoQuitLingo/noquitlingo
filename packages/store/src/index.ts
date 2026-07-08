/**
 * @lumoralingo/store - Cross-platform state management
 *
 * This package provides Zustand-based global state management
 * that works identically on Web and React Native.
 *
 * Usage:
 * ```tsx
 * import { useAuthStore, setStorageAdapter } from '@lumoralingo/store';
 *
 * // For React Native, set the native storage adapter early in app init.
 * import { mobileStorageAsync } from './nativeStorage';
 * setStorageAdapter({
 *   getItem: (key) => mobileStorageAsync.getItem(key),
 *   setItem: (key, value) => mobileStorageAsync.setItem(key, value),
 *   removeItem: (key) => mobileStorageAsync.removeItem(key),
 * });
 *
 * // Then use stores normally
 * const { user, login } = useAuthStore();
 * ```
 */

// Storage adapter
export {
  setStorageAdapter,
  getStorageAdapter,
  zustandStorage,
} from "./lib/storage";

// Auth module
export * from "./modules/auth";

// Podcast module
export * from "./modules/podcast";

// Settings module
export * from "./modules/settings";

// Compatibility export for older callers; current storage adapters wait
// for the real adapter instead of requiring a second hydration pass.
export { rehydratePersistedStores } from "./lib/rehydrate";
