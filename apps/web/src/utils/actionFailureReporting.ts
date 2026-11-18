import {
  getActionFailureDiagnostics,
  getActionFailureFeedback,
  type ActionFailureDiagnosticContext,
  type ActionFailureDiagnostics,
  type ActionFailureFallback,
  type ActionFailureFeedback,
} from "@lumoralingo/shared/feedback";

import { getWebI18nRuntime } from "../i18n/webI18n";

export function reportWebActionFailure(
  failure: unknown,
  context: ActionFailureDiagnosticContext,
): ActionFailureDiagnostics {
  const diagnostics = getActionFailureDiagnostics(failure, context);
  if (diagnostics.category === "cancelled") return diagnostics;

  const log = diagnostics.severity === "error" ? console.error : console.warn;
  log(`[${diagnostics.event}]`, diagnostics);
  return diagnostics;
}

export function resolveWebActionFailure(
  failure: unknown,
  fallback: ActionFailureFallback,
  context: ActionFailureDiagnosticContext,
): ActionFailureFeedback {
  reportWebActionFailure(failure, context);
  const feedback = getActionFailureFeedback(failure, fallback);
  try {
    const runtime = getWebI18nRuntime();
    return {
      ...feedback,
      title: runtime.formatMessage(feedback.titleDescriptor),
      message: runtime.formatMessage(feedback.messageDescriptor),
    };
  } catch {
    // Pre-bootstrap callers retain locale-neutral descriptors for later
    // presentation instead of falling back to hard-coded product copy.
    return feedback;
  }
}
