export type SignInErrorFeedback = {
  kind: "credentials" | "connection";
  message: string;
  reviewOptions: boolean;
};

const CREDENTIAL_ERROR_PATTERN =
  /invalid (?:email or password|credentials)|incorrect (?:email or password|credentials)|unauthorized/i;

export function getSignInErrorFeedback(error: unknown): SignInErrorFeedback {
  if (error instanceof Error && CREDENTIAL_ERROR_PATTERN.test(error.message)) {
    return {
      kind: "credentials",
      message: "Email or password is incorrect.",
      reviewOptions: false,
    };
  }

  return {
    kind: "connection",
    message: "Unable to sign in. Check your connection and try again.",
    reviewOptions: true,
  };
}
