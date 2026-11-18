import { useI18n } from "@lumoralingo/i18n/react";
import { useAuth } from "../../context/AuthContext";
import { getAuthSessionScope } from "../../api/auth";
import { EmailVerificationCard } from "./EmailVerificationCard";

/** Verification-only sessions never mount the requested learning subtree. */
export function EmailVerificationGate({
  compact = false,
}: { compact?: boolean } = {}) {
  const { t } = useI18n();
  const auth = useAuth();
  const scope = getAuthSessionScope();
  return (
    <div
      className={
        compact
          ? ""
          : "flex min-h-screen items-center justify-center bg-surface-canvas p-4"
      }
    >
      <div className="w-full max-w-md space-y-4">
        {auth?.user && scope ? (
          <EmailVerificationCard
            scope={scope}
            email={auth.user.email ?? ""}
            verified={auth.user.is_verified === true}
            required
            onVerified={auth.revalidateUserProfile}
          />
        ) : (
          <p role="status">{t("common:status.loading")}</p>
        )}
        <button
          type="button"
          onClick={() => void auth?.logout()}
          className="min-h-11 text-sm font-semibold text-text-secondary underline"
        >
          {t("auth:account.actions.logOut")}
        </button>
      </div>
    </div>
  );
}
