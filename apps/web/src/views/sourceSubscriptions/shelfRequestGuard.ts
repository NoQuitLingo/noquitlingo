type ShelfResponseGuardInput = {
  requestVersion: number;
  latestRequestVersion: number;
  requestSubscriptionId: number;
  activeSubscriptionId: number;
};

export const nextShelfRequestVersion = (ref: { current: number }): number => {
  ref.current += 1;
  return ref.current;
};

export const shouldApplyShelfResponse = ({
  requestVersion,
  latestRequestVersion,
  requestSubscriptionId,
  activeSubscriptionId,
}: ShelfResponseGuardInput): boolean => {
  return (
    requestVersion === latestRequestVersion &&
    requestSubscriptionId === activeSubscriptionId
  );
};
