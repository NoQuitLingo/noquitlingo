import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";

export type SignInErrorFeedback = {
  kind: "credentials" | "connection";
  messageDescriptor: MessageDescriptor;
  reviewOptions: boolean;
};

const CREDENTIAL_ERROR_PATTERN =
  /invalid (?:email or password|credentials)|incorrect (?:email or password|credentials)|unauthorized/i;

function getErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const status = Number((error as { status?: unknown }).status);
  return Number.isFinite(status) ? status : null;
}

export function getSignInErrorFeedback(error: unknown): SignInErrorFeedback {
  if (
    getErrorStatus(error) === 401 ||
    (error instanceof Error && CREDENTIAL_ERROR_PATTERN.test(error.message))
  ) {
    return {
      kind: "credentials",
      messageDescriptor: describeMessage(
        "auth:login.errors.credentialsIncorrect",
      ),
      reviewOptions: false,
    };
  }

  return {
    kind: "connection",
    messageDescriptor: describeMessage("auth:login.errors.connection"),
    reviewOptions: true,
  };
}
