import { randomUUID } from "expo-crypto";
import { Platform } from "react-native";
import { UsageAnalytics } from "@noquitlingo/shared/telemetry";
import { mobileStorage } from "../lib/mmkvStorage";
import { readMobileAnalyticsConfiguration } from "./configuration";

let runtime: UsageAnalytics | null = null;

export function peekMobileUsageAnalytics(): UsageAnalytics | null {
  return runtime;
}

/** Called after paint/admission or from Settings, never a splash prerequisite. */
export function getMobileUsageAnalytics(): UsageAnalytics | null {
  if (runtime) return runtime;
  if (
    (Platform.OS !== "android" && Platform.OS !== "ios") ||
    !readMobileAnalyticsConfiguration()
  )
    return null;
  try {
    runtime = new UsageAnalytics({
      storage: mobileStorage,
      randomUUID,
      // Even the native transport module stays dormant before consent. After
      // loading it the shared owner rechecks the captured grant/proof. Expo
      // implements omit/error/abort without our API client or a document referrer.
      loadTransport: async () => (await import("expo/fetch")).fetch,
    });
    return runtime;
  } catch {
    return null;
  }
}
