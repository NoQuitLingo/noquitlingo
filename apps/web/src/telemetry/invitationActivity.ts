import { UsageActivityBridge } from "@lumoralingo/shared/telemetry/activity";

// The reader/player path does not import the optional SDK or consent runtime.
export const webUsageActivity = new UsageActivityBridge();
