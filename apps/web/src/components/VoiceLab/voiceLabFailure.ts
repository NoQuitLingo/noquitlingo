import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";

import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

export function getVoiceLabFailureDescriptor(
  failure: unknown,
  operation: string,
  fallbackMessage: MessageDescriptor,
): MessageDescriptor {
  return resolveWebActionFailure(
    failure,
    {
      titleDescriptor: describeMessage("voice:lab.failure.title"),
      messageDescriptor: fallbackMessage,
    },
    { operation },
  ).messageDescriptor;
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
