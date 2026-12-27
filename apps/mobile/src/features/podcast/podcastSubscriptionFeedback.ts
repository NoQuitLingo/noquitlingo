import type { I18nRuntime } from "@noquitlingo/i18n";

export type PodcastSubscriptionAction = "subscribe" | "unsubscribe";

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;

const getErrorMessage = (error: unknown) => {
  if (error instanceof Error) {
    return error.message.trim();
  }

  const message = asRecord(error)?.message;
  return typeof message === "string" ? message.trim() : "";
};

export const getPodcastSubscriptionErrorMessage = (
  error: unknown,
  action: PodcastSubscriptionAction,
  t: I18nRuntime["t"],
) => {
  const errorRecord = asRecord(error);
  const status = Number(errorRecord?.status ?? NaN);
  const message = getErrorMessage(error);

  if (status === 401 || status === 403) {
    return t("podcast:subscription.sessionExpired");
  }

  if (
    status === 408 ||
    /network request failed|failed to fetch|networkerror|timed?\s*out|offline/i.test(
      message,
    )
  ) {
    return t("podcast:subscription.network");
  }

  if (action === "unsubscribe" && status === 404) {
    return t("podcast:subscription.alreadyRemoved");
  }

  if (
    action === "subscribe" &&
    (status === 409 || /already subscribed|already exists/i.test(message))
  ) {
    return t("podcast:subscription.alreadySubscribed");
  }

  if (
    action === "subscribe" &&
    (status === 400 ||
      status === 422 ||
      /rss|feed.*(?:parse|invalid)|(?:parse|invalid).*feed/i.test(message))
  ) {
    return t("podcast:subscription.invalidFeed");
  }

  return action === "subscribe"
    ? t("podcast:subscription.subscribeFailed")
    : t("podcast:subscription.unsubscribeFailed");
};
