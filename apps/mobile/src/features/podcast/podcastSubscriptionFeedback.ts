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
) => {
  const errorRecord = asRecord(error);
  const status = Number(errorRecord?.status ?? NaN);
  const message = getErrorMessage(error);

  if (status === 401 || status === 403) {
    return "Your session has expired. Sign in again, then try once more.";
  }

  if (
    status === 408 ||
    /network request failed|failed to fetch|networkerror|timed?\s*out|offline/i.test(
      message,
    )
  ) {
    return "Check your internet connection and try again.";
  }

  if (action === "unsubscribe" && status === 404) {
    return "This podcast is no longer in your subscriptions.";
  }

  if (
    action === "subscribe" &&
    (status === 409 || /already subscribed|already exists/i.test(message))
  ) {
    return "You're already subscribed to this podcast.";
  }

  if (
    action === "subscribe" &&
    (status === 400 ||
      status === 422 ||
      /rss|feed.*(?:parse|invalid)|(?:parse|invalid).*feed/i.test(message))
  ) {
    return "This podcast feed couldn't be read. Check the feed and try again.";
  }

  return action === "subscribe"
    ? "We couldn't subscribe to this podcast. Try again."
    : "We couldn't unsubscribe from this podcast. Try again.";
};
