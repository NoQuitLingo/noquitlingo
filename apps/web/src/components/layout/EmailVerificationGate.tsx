import { useI18n } from "@noquitlingo/i18n/react";
import { useAuth } from "../../context/AuthContext";
import { getAuthSessionScope } from "../../api/auth";
import { EmailVerificationCard } from "./EmailVerificationCard";
import { useOptionalToast } from "../ui/Toast";
import { AuthPageFrame } from "./AuthPageFrame";

/** Verification-only sessions never mount the requested learning subtree. */
export function EmailVerificationGate() {
  const { t } = useI18n();
  const auth = useAuth();
  const toast = useOptionalToast();
  const scope = getAuthSessionScope();
  const backToSignIn = () => {
    void auth.logout().catch(() => {
      toast?.addToast(t("auth:account.errors.logoutMessage"), "error");
    });
  };
  return (
    <AuthPageFrame>
      {auth?.user && scope ? (
        <EmailVerificationCard
          scope={scope}
          email={auth.user.email ?? ""}
          verified={auth.user.is_verified === true}
          required
          headingAs="h1"
          onBackToSignIn={backToSignIn}
          onVerified={auth.revalidateUserProfile}
        />
      ) : (
        <p role="status">{t("common:status.loading")}</p>
      )}
    </AuthPageFrame>
  );
}
