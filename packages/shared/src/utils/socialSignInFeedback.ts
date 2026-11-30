import { ApiError } from "@lumoralingo/api";
import type { MessageKey } from "@lumoralingo/i18n";

export function signupInviteErrorKey(error: unknown): MessageKey | undefined {
  if (!(error instanceof ApiError)) return;
  if (error.code === "auth.invite.required")
    return "auth:register.errors.invitationRequired";
  if (error.code === "auth.invite.invalid")
    return "auth:register.errors.invalidInvitation";
}

export function socialSignInErrorKey(error: unknown): MessageKey {
  const invitation = signupInviteErrorKey(error);
  if (invitation) return invitation;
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
