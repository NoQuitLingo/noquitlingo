/**
 * Platform Adapter Initialization for React Native
 *
 * This file sets up the platform-specific adapters for shared hooks.
 * Import this early in your app entry point (_layout.tsx).
 */

import { AppState, AppStateStatus } from "react-native";
import {
  normalizeBackendOrigin,
  setPlatformAdapter,
} from "@lumoralingo/shared";
import { authService } from "@lumoralingo/api";
import {
  setStorageAdapter,
  rehydratePersistedStores,
  useSettingsStore,
} from "@lumoralingo/store";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";

type BackendOverrideSettingsLike = {
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
};

let platformAdaptersInitialized = false;
let settingsStoreUnsubscribe: (() => void) | null = null;

function normalizeApiBaseUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return "";
  }

  try {
    return normalizeBackendOrigin(trimmed);
  } catch {
    return trimmed.replace(/\/$/, "");
  }
}

function resolveApiBaseUrlFromSettings(
  settings: BackendOverrideSettingsLike,
  fallbackApiBaseUrl: string,
): string {
  if (!settings.backendOverrideEnabled) {
    return fallbackApiBaseUrl;
  }

  const override = settings.backendBaseUrl?.trim();
  if (!override) {
    return fallbackApiBaseUrl;
  }

  try {
    return normalizeBackendOrigin(override);
  } catch {
    console.warn("[Platform] Invalid backend override URL, using fallback.");
    return fallbackApiBaseUrl;
  }
}

/**
 * Initialize all platform adapters
 */
export function initializePlatformAdapters() {
  if (platformAdaptersInitialized) {
    return;
  }
  platformAdaptersInitialized = true;

  // 1. Set storage adapter for auth tokens and store persistence
  const asyncStorageAdapter = {
    getItem: async (key: string) => AsyncStorage.getItem(key),
    setItem: async (key: string, value: string) =>
      AsyncStorage.setItem(key, value),
    removeItem: async (key: string) => AsyncStorage.removeItem(key),
  };

  authService.setStorage(asyncStorageAdapter);
  setStorageAdapter(asyncStorageAdapter);

  // Trigger re-hydration now that the real storage adapter is set
  // (Stores may have already tried to hydrate with the default broken localStorage)
  rehydratePersistedStores();

  // 2. Set platform adapter for shared hooks
  setPlatformAdapter({
    visibility: {
      onVisibilityChange: (callback) => {
        const subscription = AppState.addEventListener(
          "change",
          (nextAppState: AppStateStatus) => {
            callback(nextAppState === "active");
          },
        );
        return () => subscription.remove();
      },
    },
  });

  console.log("[Platform] Adapters initialized for React Native");

  // 3. Resolve API base URL from shared settings contract.
  const fallbackApiBaseUrl = detectApiUrl();

  const applyApiBaseUrl = (settings: BackendOverrideSettingsLike) => {
    const resolvedApiBaseUrl = resolveApiBaseUrlFromSettings(
      settings,
      fallbackApiBaseUrl,
    );
    if (resolvedApiBaseUrl !== currentApiBaseUrl) {
      setApiBaseUrl(resolvedApiBaseUrl);
    }
  };

  applyApiBaseUrl(useSettingsStore.getState());

  settingsStoreUnsubscribe?.();
  settingsStoreUnsubscribe = useSettingsStore.subscribe((state) => {
    applyApiBaseUrl(state);
  });
}

export let currentApiBaseUrl = "";

export function getApiBaseUrl() {
  return currentApiBaseUrl;
}

/**
 * Set the API base URL for mobile
 */
export function setApiBaseUrl(url: string) {
  const normalizedUrl = normalizeApiBaseUrl(url);
  currentApiBaseUrl = normalizedUrl;
  authService.setBaseUrl(normalizedUrl);
  console.log("[Platform] API base URL set to:", normalizedUrl);
}

function detectApiUrl() {
  // 1. Use explicit env override when provided
  const configuredUrl =
    process.env.EXPO_PUBLIC_API_BASE_URL ||
    (Constants.expoConfig?.extra?.apiBaseUrl as string | undefined);
  if (configuredUrl) {
    const normalized = normalizeApiBaseUrl(configuredUrl);
    console.log(`[Platform] Using configured API URL: ${normalized}`);
    return normalized;
  }

  // 2. Use Expo's auto-detected host
  if (Constants.expoConfig?.hostUri) {
    const ip = Constants.expoConfig.hostUri.split(":")[0];
    const url = normalizeApiBaseUrl(`http://${ip}:8000`);
    console.log(
      `[Platform] Auto-detected host: ${url} (from ${Constants.expoConfig.hostUri})`,
    );
    return url;
  }

  // 3. Fallback for simulators and local web
  const fallbackUrl = normalizeApiBaseUrl("http://localhost:8000");
  console.log(`[Platform] Using fallback URL: ${fallbackUrl}`);
  return fallbackUrl;
}
