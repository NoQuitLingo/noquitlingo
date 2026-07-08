/**
 * Storage Adapter for Zustand Persist Middleware
 * Works with both Web (localStorage) and React Native storage adapters.
 */

import { StateStorage } from "zustand/middleware";
import { TokenStorage, localStorageAdapter } from "@lumoralingo/api";

const canUseBrowserLocalStorage = typeof localStorage !== "undefined";

let storageAdapter: TokenStorage | null = canUseBrowserLocalStorage
  ? localStorageAdapter
  : null;
let adapterReadyResolvers: Array<(adapter: TokenStorage) => void> = [];

async function waitForStorageAdapter(): Promise<TokenStorage> {
  if (storageAdapter) {
    return storageAdapter;
  }

  return new Promise((resolve) => {
    adapterReadyResolvers.push(resolve);
  });
}

/**
 * Set the storage adapter for cross-platform compatibility
 * Call this early in app initialization for React Native
 */
export function setStorageAdapter(adapter: TokenStorage) {
  storageAdapter = adapter;
  const pendingResolvers = adapterReadyResolvers;
  adapterReadyResolvers = [];
  pendingResolvers.forEach((resolve) => resolve(adapter));
}

/**
 * Get the current storage adapter
 */
export function getStorageAdapter(): TokenStorage {
  return storageAdapter ?? localStorageAdapter;
}

/**
 * Zustand-compatible StateStorage implementation
 * Uses the configured TokenStorage adapter.
 *
 * Wraps calls in try/catch to handle the case where the adapter
 * hasn't been swapped yet (e.g., React Native before native storage init,
 * where localStorageAdapter would fail because localStorage is undefined).
 */
export const zustandStorage: StateStorage = {
  getItem: async (name: string): Promise<string | null> => {
    const adapter = await waitForStorageAdapter();
    return await adapter.getItem(name);
  },
  setItem: async (name: string, value: string): Promise<void> => {
    const adapter = await waitForStorageAdapter();
    await adapter.setItem(name, value);
  },
  removeItem: async (name: string): Promise<void> => {
    const adapter = await waitForStorageAdapter();
    await adapter.removeItem(name);
  },
};
