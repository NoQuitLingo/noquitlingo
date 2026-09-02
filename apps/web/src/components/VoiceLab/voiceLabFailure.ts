import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

export function getVoiceLabFailureMessage(
  failure: unknown,
  operation: string,
  fallbackMessage: string,
): string {
  return resolveWebActionFailure(
    failure,
    { title: "Voice feature unavailable", message: fallbackMessage },
    { operation },
  ).message;
}

export function reportVoiceLabFailure(
  failure: unknown,
  operation: string,
): void {
  reportWebActionFailure(failure, {
    operation,
    severity: "warning",
  });
}
