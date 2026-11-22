import { useI18n } from "@lumoralingo/i18n/react";
import { useAuth } from "../../context/AuthContext";
import { getAuthSessionScope } from "../../api/auth";
import { EmailVerificationCard } from "./EmailVerificationCard";
import { AuthPageFrame } from "./AuthPageFrame";
import { authTextActionClass } from "./authFormStyles";

/** Verification-only sessions never mount the requested learning subtree. */
export function EmailVerificationGate({
  compact = false,
}: { compact?: boolean } = {}) {
  const { t } = useI18n();
  const auth = useAuth();
  const scope = getAuthSessionScope();
  const content = (
    <>
      {auth?.user && scope ? (
        <EmailVerificationCard
          scope={scope}
          email={auth.user.email ?? ""}
          verified={auth.user.is_verified === true}
          required
          headingAs={compact ? "h2" : "h1"}
          onVerified={auth.revalidateUserProfile}
        />
      ) : (
        <p role="status">{t("common:status.loading")}</p>
      )}
      <div className="flex justify-center">
        <button
          type="button"
          onClick={() => void auth?.logout()}
          className={authTextActionClass}
        >
          {t("auth:account.actions.logOut")}
        </button>
      </div>
    </>
  );
  return compact ? (
    <div className="min-w-0 space-y-2">{content}</div>
  ) : (
    <AuthPageFrame>{content}</AuthPageFrame>
  );
}
