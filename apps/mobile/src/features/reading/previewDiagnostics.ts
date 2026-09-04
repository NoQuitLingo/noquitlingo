import {
  beginPreviewDiagnostics,
  flushPendingPreviewDiagnostics,
  PREVIEW_DIAGNOSTICS_ENABLED,
  type PreviewDiagnosticEventInput,
  type PreviewDiagnosticsHandle,
} from "../diagnostics/previewDiagnostics";
import { consumeReadingPreviewNavigationStart } from "./previewNavigationTiming";

export const READING_PREVIEW_DIAGNOSTICS_ENABLED = PREVIEW_DIAGNOSTICS_ENABLED;

let activeSession: PreviewDiagnosticsHandle | null = null;

export const flushPendingReadingPreviewDiagnostics =
  flushPendingPreviewDiagnostics;

export function ensureReadingPreviewDiagnosticsSession(
  sourceId: string,
  sourceType: string,
) {
  if (!READING_PREVIEW_DIAGNOSTICS_ENABLED || !sourceId.trim()) return null;
  const key = `reading:${sourceType}:${sourceId}`;
  if (activeSession?.key === key) return activeSession;
  if (activeSession) void activeSession.end("source_change");
  const sessionStartedAtMs = Date.now();
  activeSession = beginPreviewDiagnostics({
    module: "reading",
    subjectId: sourceId,
    subjectType: sourceType,
    observeApiRequests: true,
  });
  const navigationEntry =
    consumeReadingPreviewNavigationStart(sessionStartedAtMs);
  if (navigationEntry) {
    activeSession?.record("navigation.entry", {
      elapsedMs: navigationEntry.navigationToSessionMs,
      dimensions: { trigger: navigationEntry.trigger },
      measurements: {
        navigation_to_session_ms: navigationEntry.navigationToSessionMs,
        js_runtime_to_navigation_ms: navigationEntry.jsRuntimeToNavigationMs,
        js_runtime_to_session_ms: navigationEntry.jsRuntimeToSessionMs,
      },
    });
  }
  return activeSession;
}

export function recordReadingPreviewDiagnostic(
  name: string,
  input: PreviewDiagnosticEventInput = {},
) {
  activeSession?.record(name, input);
}

export async function endReadingPreviewDiagnosticsSession(
  outcome = "unmount",
  expectedKey?: string,
) {
  const session = activeSession;
  if (expectedKey && session?.key !== expectedKey) return;
  activeSession = null;
  await session?.end(outcome);
}
