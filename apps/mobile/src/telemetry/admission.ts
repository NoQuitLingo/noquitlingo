import { Platform } from "react-native";
import { authService } from "@noquitlingo/api";
import { useAuthStore } from "@noquitlingo/store";
import type { UsageAnalytics } from "@noquitlingo/shared/telemetry";
import { readMobileAnalyticsConfiguration } from "./configuration";
import { bindMobileActiveUse } from "./invitationActivity";

/** App-lived, synchronous retirement; no React render or storage await is a gate. */
export function startMobileUsageAnalytics(
  loadRuntime: () => Promise<{
    getMobileUsageAnalytics(): UsageAnalytics | null;
  }> = () => import("./usageAnalytics"),
): () => void {
  let disposed = false;
  let generation = 0;
  let proof: (() => boolean) | null = null;
  let owner: UsageAnalytics | null = null;
  let unbindActiveUse: (() => void) | null = null;
  let activityCurrent: (() => boolean) | null = null;
  let activityOwner: UsageAnalytics | null = null;
  const retireActivity = () => {
    activityCurrent = null;
    activityOwner = null;
    unbindActiveUse?.();
    unbindActiveUse = null;
  };
  const retire = () => {
    generation++;
    proof = null;
    owner?.leave();
    // A short online/profile lease is not a bound on actual background listening.
    // This local-only counter has no SDK queue or network authority.
    if (!activityCurrent?.()) retireActivity();
  };
  const synchronize = () => {
    const state = useAuthStore.getState();
    const next = state.remoteAdmission;
    const platform = Platform.OS;
    const configuration = readMobileAnalyticsConfiguration();
    if (activityCurrent && !activityCurrent()) retireActivity();
    if (
      disposed ||
      !configuration ||
      (platform !== "android" && platform !== "ios") ||
      !state.isInitialized ||
      state.isLoading ||
      state.retainedLocalAccess ||
      !state.user ||
      !state.displayUntil ||
      state.displayUntil <= Date.now() ||
      (state.user.email_verification_required &&
        state.user.is_verified !== true) ||
      !next?.()
    ) {
      retire();
      return;
    }
    if (proof === next) return;
    retire();
    proof = next;
    const epoch = generation;
    const account = String(state.user.id);
    const backend = authService.getBaseUrl();
    const isCurrent = () => {
      const current = useAuthStore.getState();
      return (
        !disposed &&
        epoch === generation &&
        proof === next &&
        current.remoteAdmission === next &&
        next() &&
        String(current.user?.id) === account &&
        !current.retainedLocalAccess &&
        !current.isLoading &&
        (current.displayUntil ?? 0) > Date.now() &&
        authService.getBaseUrl() === backend &&
        (!current.user?.email_verification_required ||
          current.user.is_verified === true)
      );
    };
    void loadRuntime()
      .then(async ({ getMobileUsageAnalytics }) => {
        if (!isCurrent()) return;
        const runtime = getMobileUsageAnalytics();
        if (!runtime) return;
        owner = runtime;
        // Mobile has no Desktop Local-Only picker. Its explicit configuration
        // declares the mode; the resolver still requires an exact backend match.
        await runtime.admit(
          {
            mode: configuration.mode,
            backend,
            account,
            admitted: true,
            platform,
            isCurrent,
          },
          configuration,
        );
        if (!isCurrent() || !runtime.getDisclosure()) return;
        if (activityCurrent?.() && activityOwner === runtime) return;
        retireActivity();
        const scope = authService.getSessionScope();
        const localIdentityCurrent = authService.captureLocalAdmissionGuard();
        const configurationKey = JSON.stringify(configuration);
        const localCurrent = () => {
          const selected = useAuthStore.getState();
          return (
            !disposed &&
            localIdentityCurrent() &&
            scope !== null &&
            selected.sessionScope === scope &&
            authService.getSessionScope() === scope &&
            String(selected.user?.id) === account &&
            authService.getBaseUrl() === backend &&
            JSON.stringify(readMobileAnalyticsConfiguration()) ===
              configurationKey
          );
        };
        if (!localCurrent()) return;
        activityCurrent = localCurrent;
        activityOwner = runtime;
        unbindActiveUse = bindMobileActiveUse(
          runtime.createActiveUse(localCurrent),
          runtime.learning,
        );
      })
      .catch(() => {
        if (epoch === generation) retire();
      });
  };
  const unbindState = useAuthStore.subscribe(synchronize);
  const unbindToken = authService.subscribeAccessToken((token) => {
    if (token === null) retire();
  });
  synchronize();
  return () => {
    disposed = true;
    unbindState();
    unbindToken();
    retire();
  };
}
