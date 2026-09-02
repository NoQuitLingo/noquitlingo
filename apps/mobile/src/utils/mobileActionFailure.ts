import {
  getActionFailureDiagnostics,
  getActionFailureFeedback,
  type ActionFailureDiagnosticContext,
  type ActionFailureDiagnostics,
  type ActionFailureFeedback,
} from "@lumoralingo/shared";

export type MobileActionFailureFeedback = ActionFailureFeedback;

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
  fallback: MobileActionFailureFeedback,
  context?: ActionFailureDiagnosticContext,
): MobileActionFailureFeedback {
  if (context) reportMobileActionFailure(failure, context);
  return getActionFailureFeedback(failure, fallback);
}
