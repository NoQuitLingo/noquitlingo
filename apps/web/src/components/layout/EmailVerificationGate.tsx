import { useI18n } from "@lumoralingo/i18n/react";
import { useAuth } from "../../context/AuthContext";
import { getAuthSessionScope } from "../../api/auth";
import { EmailVerificationCard } from "./EmailVerificationCard";
import { useOptionalToast } from "../ui/Toast";
import { AuthPageFrame } from "./AuthPageFrame";

/** Verification-only sessions never mount the requested learning subtree. */
export function EmailVerificationGate({
  compact = false,
}: { compact?: boolean } = {}) {
  const { t } = useI18n();
  const auth = useAuth();
  const toast = useOptionalToast();
  const scope = getAuthSessionScope();
  const backToSignIn = () => {
    void auth.logout().catch(() => {
      toast?.addToast(t("auth:account.errors.logoutMessage"), "error");
    });
  };
  const content =
    auth?.user && scope ? (
      <EmailVerificationCard
        scope={scope}
        email={auth.user.email ?? ""}
        verified={auth.user.is_verified === true}
        required
        headingAs={compact ? "h2" : "h1"}
        onBackToSignIn={compact ? undefined : backToSignIn}
        onVerified={auth.revalidateUserProfile}
      />
    ) : (
      <p role="status">{t("common:status.loading")}</p>
    );
  return compact ? (
    <div className="min-w-0 space-y-2">{content}</div>
  ) : (
    <AuthPageFrame>{content}</AuthPageFrame>
  );
}
