import React from "react";
import type { ErrorInfo, ReactNode } from "react";
import { useI18n } from "@lumoralingo/i18n/react";

import { reportWebActionFailure } from "../utils/actionFailureReporting";
import { AuthPageFrame, AuthPanel } from "./layout/AuthPageFrame";
import { authSubmitClass } from "./layout/authFormStyles";

interface LogErrorBoundaryProps {
  children: ReactNode;
}

interface LogErrorBoundaryState {
  hasError: boolean;
}

interface ApplicationRecoveryStateProps {
  onReload: () => void;
}

export function ApplicationRecoveryState({
  onReload,
}: ApplicationRecoveryStateProps) {
  const { t } = useI18n();

  return (
    <AuthPageFrame>
      <AuthPanel aria-labelledby="app-recovery-title" className="space-y-5">
        <h1
          id="app-recovery-title"
          className="text-2xl font-bold leading-tight"
        >
          {t("common:recovery.title")}
        </h1>
        <p className="text-base leading-relaxed text-text-secondary">
          {t("common:recovery.message")}
        </p>
        <button type="button" onClick={onReload} className={authSubmitClass}>
          {t("common:recovery.action")}
        </button>
      </AuthPanel>
    </AuthPageFrame>
  );
}

class LogErrorBoundary extends React.Component<
  LogErrorBoundaryProps,
  LogErrorBoundaryState
> {
  constructor(props: LogErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): LogErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, _errorInfo: ErrorInfo) {
    reportWebActionFailure(error, {
      operation: "app.render",
      severity: "error",
    });
  }

  render() {
    if (this.state.hasError) {
      return (
        <ApplicationRecoveryState onReload={() => window.location.reload()} />
      );
    }

    return this.props.children;
  }
}

export default LogErrorBoundary;
