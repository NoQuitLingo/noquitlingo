import { useI18n } from "@lumoralingo/i18n/react";
import { useUsageCapabilities } from "./useUsageCapabilities";

export function useUsageAllowancePresentation() {
  const { t, formatter } = useI18n();
  const { snapshot, status, refresh } = useUsageCapabilities();
  const reason = snapshot?.limiting_reason;
  const message =
    status === "loading"
      ? t("settings:usage.loading")
      : status === "error"
        ? t("settings:usage.unavailable")
        : reason === "email_verification_required"
          ? t("errors:usage.emailVerificationRequired")
          : reason === "quota_exhausted"
            ? snapshot?.shared_budget.next_reset_at
              ? t("errors:usage.quotaResets", {
                  resetAt: new Date(snapshot.shared_budget.next_reset_at),
                })
              : t("errors:usage.quotaExhausted")
            : reason === "concurrency_limited"
              ? t("errors:usage.concurrencyLimited")
              : reason
                ? t("errors:usage.temporarilyUnavailable")
                : null;
  return {
    visible: status !== "unmanaged" && snapshot?.enforcement !== "self_hosted",
    title: t("settings:usage.title"),
    message,
    pending: snapshot?.shared_budget.pending_remote_work
      ? t("settings:usage.pending")
      : null,
    concurrency: snapshot
      ? t("settings:usage.active", {
          active: formatter.formatNumber(
            snapshot.concurrency.active_operations,
          ),
          limit: formatter.formatNumber(
            snapshot.concurrency.max_active_operations,
          ),
        })
      : null,
    rows:
      snapshot?.features.map((feature) => {
        const allowance = feature.allowance;
        const divisor = allowance?.unit === "milliseconds" ? 1000 : 1;
        return {
          id: feature.id,
          title: t(`settings:usage.features.${feature.id}`),
          unavailable: !feature.enabled
            ? t("settings:usage.notOffered")
            : !feature.available
              ? feature.reason === "quota_exhausted"
                ? t("errors:usage.quotaExhausted")
                : feature.reason === "email_verification_required"
                  ? t("errors:usage.emailVerificationRequired")
                  : t("errors:usage.temporarilyUnavailable")
              : null,
          windows: allowance
            ? (["daily", "monthly"] as const).map((period) => {
                const value = allowance[period];
                const number = (amount: number) =>
                  formatter.formatNumber(amount / divisor, {
                    maximumFractionDigits: 1,
                  });
                return {
                  period,
                  summary: t(`settings:usage.${period}`, {
                    remaining: number(value.remaining),
                    limit: number(value.limit),
                    unit: t(`settings:usage.units.${allowance.unit}`),
                  }),
                  consumption: t("settings:usage.consumption", {
                    used: number(value.used),
                    reserved: number(value.reserved),
                  }),
                  reset: t("settings:usage.reset", {
                    time: formatter.formatInstant(value.reset_at, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }),
                  }),
                };
              })
            : [],
        };
      }) ?? [],
    refresh,
    refreshLabel: t("common:actions.refresh"),
  };
}
