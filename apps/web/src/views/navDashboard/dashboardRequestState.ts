export const isCurrentDashboardRequest = (
  requestVersion: number,
  currentVersion: number,
) => requestVersion === currentVersion;

export const applyDashboardRequestError = ({
  requestVersion,
  currentVersion,
  error,
  setError,
}: {
  requestVersion: number;
  currentVersion: number;
  error: unknown;
  setError: (value: string | null) => void;
}) => {
  if (!isCurrentDashboardRequest(requestVersion, currentVersion)) {
    return;
  }

  setError(error instanceof Error ? error.message : "Failed to load dashboard");
};

export const finishDashboardRequestLoading = ({
  requestVersion,
  currentVersion,
  silent,
  setLoading,
}: {
  requestVersion: number;
  currentVersion: number;
  silent: boolean;
  setLoading: (value: boolean) => void;
}) => {
  if (silent || !isCurrentDashboardRequest(requestVersion, currentVersion)) {
    return;
  }

  setLoading(false);
};
