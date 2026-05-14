type NavShelfCoverHydrationCandidate = {
  subscription_id: number;
  source_id: string;
  source_type: string;
};

export const getNavShelfCoverHydrationTargets = <
  T extends NavShelfCoverHydrationCandidate,
>(
  subscriptions: T[],
): T[] => {
  // Remote shelf covers can contain embedded base64 payloads. Local reading covers
  // are backend asset URLs, so they are safe to hydrate on the nav dashboard.
  return subscriptions.filter(
    (subscription) =>
      subscription.source_type === "reading" &&
      subscription.source_id === "builtin:reading:local",
  );
};
