import { getActionFailureFeedback } from "@lumoralingo/shared";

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

  setError(
    getActionFailureFeedback(error, {
      title: "Home unavailable",
      message: "We couldn't load your home screen. Try again.",
    }).message,
  );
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
