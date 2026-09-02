import React from "react";
import type { ErrorInfo, ReactNode } from "react";

import { reportWebActionFailure } from "../utils/actionFailureReporting";

interface LogErrorBoundaryProps {
  children: ReactNode;
}

interface LogErrorBoundaryState {
  hasError: boolean;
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
        <div className="flex flex-col items-center justify-center p-8 h-screen bg-surface-canvas text-center">
          <h2 className="mb-4 text-xl font-bold text-text-primary">
            LumoraLingo needs to reload
          </h2>
          <p className="mb-8 max-w-lg text-sm leading-6 text-text-secondary">
            Something unexpected happened. Reload the app to continue from your
            most recently saved progress.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-action-primary-bg px-4 py-2 text-sm font-semibold text-action-primary-fg transition-colors hover:bg-action-primary-bg/90"
          >
            Reload LumoraLingo
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export default LogErrorBoundary;
