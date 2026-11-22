import { ApiError } from "@lumoralingo/api";
import type { MessageKey } from "@lumoralingo/i18n";

export function socialSignInErrorKey(error: unknown): MessageKey {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "auth.social.existing.account":
        return "auth:social.existingAccount";
      case "auth.social.registration.closed":
        return "auth:social.registrationClosed";
      case "auth.social.wrong.account":
        return "auth:social.wrongAccount";
      default:
        if (error.isServerError())
          return "auth:login.errors.serviceUnavailable";
    }
  }
  return "auth:social.failed";
}
