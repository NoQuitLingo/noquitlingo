import { message, type MessageDescriptor } from "@lumoralingo/i18n";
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
  setError: (value: MessageDescriptor | null) => void;
}) => {
  if (!isCurrentDashboardRequest(requestVersion, currentVersion)) {
    return;
  }

  setError(
    getActionFailureFeedback(error, {
      titleDescriptor: message("navigation:dashboard.errors.homeTitle"),
      messageDescriptor: message("navigation:dashboard.errors.homeMessage"),
    }).messageDescriptor,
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
