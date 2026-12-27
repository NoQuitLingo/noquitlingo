import {
  getActionFailureDiagnostics,
  getActionFailureFeedback,
  type ActionFailureDiagnosticContext,
  type ActionFailureDiagnostics,
  type ActionFailureFallback,
  type ActionFailureFeedback,
} from "@noquitlingo/shared";

import { getMobileI18nRuntime } from "../i18n/mobileI18n";

export type MobileActionFailureFeedback = ActionFailureFeedback;
export type MobileActionFailureFallback = ActionFailureFallback;

export function reportMobileActionFailure(
  failure: unknown,
  context: ActionFailureDiagnosticContext,
): ActionFailureDiagnostics {
  const diagnostics = getActionFailureDiagnostics(failure, context);
  if (diagnostics.category === "cancelled") return diagnostics;

  // React Native reserves console.error for development LogBox product defects.
  // Operational failures stay noticeable without presenting a second UI error.
  console.warn(`[${diagnostics.event}:${diagnostics.severity}]`, diagnostics);
  return diagnostics;
}

/**
 * Maps failures to stable product copy and, when an operation is supplied,
 * emits bounded diagnostics without raw backend/native messages.
 */
export function getMobileActionFailureFeedback(
  failure: unknown,
  fallback: MobileActionFailureFallback,
  context?: ActionFailureDiagnosticContext,
): MobileActionFailureFeedback {
  if (context) reportMobileActionFailure(failure, context);
  const feedback = getActionFailureFeedback(failure, fallback);
  try {
    const runtime = getMobileI18nRuntime();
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
