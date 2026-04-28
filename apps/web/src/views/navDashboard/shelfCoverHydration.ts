type NavShelfCoverHydrationCandidate = {
  subscription_id: number;
  source_id: string;
  source_type: string;
};

export const getNavShelfCoverHydrationTargets = <
  T extends NavShelfCoverHydrationCandidate,
>(
  _subscriptions: T[],
): T[] => {
  // Full shelf cover payloads contain embedded base64 images and are too heavy for /nav.
  return [];
};
