import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Trash2 } from "lucide-react";
import {
  authService,
  AuthRuntimeChangedError,
  isSocialCancellation,
  type SocialProvider,
} from "@noquitlingo/api";
import { accountDeletionErrorKey } from "@noquitlingo/shared/accounts";
import { socialSignInErrorKey, useCacheAdmission } from "@noquitlingo/shared";
import { useI18n } from "@noquitlingo/i18n/react";
import type { MessageKey } from "@noquitlingo/i18n";
import { ConfirmDialog } from "../ui";
import { useAuth } from "../../context/AuthContext";
import { readAccountRegistry } from "../../auth/accountProfiles";
import { getWebClientCache } from "../../lib/webClientCache";
import { getRuntimeOrigin } from "../../utils/runtimeOrigin";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import {
  forgetBrowserProviderSignIn,
  startBrowserProviderSignIn,
} from "../../views/auth/browserProviderSignIn";
import { useOptionalToast } from "../ui/Toast";
import { signInWithDesktopProvider } from "../../views/auth/desktopProviderSignIn";

export function SettingsAccountDeletion() {
  const { t } = useI18n();
  const { user } = useAuth();
  const admission = useCacheAdmission(getWebClientCache());
  const registry = readAccountRegistry();
  const activeAccount = registry.accounts.find(
    (account) => account.id === registry.activeAccountId,
  );
  if (
    (user?.passwordless_provider &&
      !isDesktopRuntime() &&
      activeAccount?.backendBaseUrl !== getRuntimeOrigin()) ||
    user?.isLocalProfile ||
    !user?.email ||
    !activeAccount ||
    !admission.scope
  )
    return null;
  return (
    <section
      aria-label={t("auth:account.delete.title")}
      className="border-t border-border-default pt-4"
    >
      <DeleteOnlineAccount
        key={`${admission.scope}:${admission.epoch}`}
        email={user.email}
        server={activeAccount.backendBaseUrl}
        provider={user.passwordless_provider}
      />
    </section>
  );
}

export function DeleteOnlineAccount({
  email,
  server,
  provider,
}: {
  email: string;
  server: string;
  provider?: SocialProvider | null;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { user, setUser, loginWithProvider } = useAuth();
  const toast = useOptionalToast();
  const providerAttempt = useRef<AbortController | null>(null);
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted || !providerAttempt.current) return;
      providerAttempt.current.abort();
      providerAttempt.current = null;
      forgetBrowserProviderSignIn();
      setBusy(false);
      setWaitingForDesktopProvider(false);
    };
    window.addEventListener("pageshow", restore);
    return () => {
      providerAttempt.current?.abort();
      window.removeEventListener("pageshow", restore);
    };
  }, []);
  const [confirmation, setConfirmation] = useState<{
    scope: string;
    current: () => boolean;
  } | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [waitingForDesktopProvider, setWaitingForDesktopProvider] =
    useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const close = () => {
    if (waitingForDesktopProvider) providerAttempt.current?.abort();
    if (!busy || waitingForDesktopProvider) {
      setConfirmation(null);
      setPassword("");
      setError(null);
    }
  };
  const submit = async () => {
    if (
      !confirmation ||
      busy ||
      providerAttempt.current ||
      (!provider && !password)
    )
      return;
    setBusy(true);
    setError(null);
    if (provider) {
      if (!user?.id) {
        setBusy(false);
        return;
      }
      const previousAccount = readAccountRegistry().activeAccountId;
      const controller = new AbortController();
      providerAttempt.current = controller;
      const localOwnerCurrent = authService.captureLocalAdmissionGuard();
      const ownsConfirmation = () =>
        !controller.signal.aborted &&
        localOwnerCurrent() &&
        readAccountRegistry().activeAccountId === previousAccount &&
        authService.getSessionScope() === confirmation.scope;
      const isCurrent = () => confirmation.current() && ownsConfirmation();
      const desktop = isDesktopRuntime();
      let browserNavigating = false;
      try {
        if (desktop) {
          setWaitingForDesktopProvider(true);
          const session = await signInWithDesktopProvider({
            provider,
            origin: server,
            expectedUserId: Number(user.id),
            isCurrent,
            signal: controller.signal,
          });
          if (!isCurrent()) throw new AuthRuntimeChangedError();
          setWaitingForDesktopProvider(false);
          await loginWithProvider(session);
          if (!ownsConfirmation()) throw new AuthRuntimeChangedError();
          const credentialsCurrent = authService.captureRuntimeGuard();
          await authService.deleteAccount(
            null,
            confirmation.scope,
            () => ownsConfirmation() && credentialsCurrent(),
          );
          setConfirmation(null);
          if (!readAccountRegistry().activeAccountId) {
            setUser(null);
            navigate("/login", { replace: true });
          }
          return;
        }
        await startBrowserProviderSignIn(
          provider,
          {
            kind: "delete",
            subject: String(user.id),
            previousAccount,
            scope: confirmation.scope,
          },
          isCurrent,
          controller.signal,
        );
        browserNavigating = true;
      } catch (failure) {
        if (
          ownsConfirmation() &&
          !(failure instanceof AuthRuntimeChangedError) &&
          !isSocialCancellation(failure)
        )
          toast?.addToast(t(socialSignInErrorKey(failure)), "warning");
      } finally {
        if (!browserNavigating && providerAttempt.current === controller) {
          providerAttempt.current = null;
          setBusy(false);
          setWaitingForDesktopProvider(false);
        }
      }
      return;
    }
    try {
      await authService.deleteAccount(
        password,
        confirmation.scope,
        confirmation.current,
      );
      setPassword("");
      setConfirmation(null);
      if (!readAccountRegistry().activeAccountId) {
        setUser(null);
        navigate("/login", { replace: true });
      }
    } catch (failure) {
      setError(accountDeletionErrorKey(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="flex w-full cursor-pointer items-center gap-3 py-3 text-start text-sm font-medium text-status-error-fg"
        onClick={() => {
          const scope = authService.getSessionScope();
          if (!scope) return;
          setPassword("");
          setError(null);
          setConfirmation({
            scope,
            current: authService.captureLocalAdmissionGuard(),
          });
        }}
      >
        <Trash2 className="h-4 w-4 shrink-0" />
        {t("auth:account.delete.action")}
      </button>
      <ConfirmDialog
        isOpen={confirmation !== null}
        onClose={close}
        onConfirm={submit}
        title={t(
          provider
            ? "auth:account.delete.title"
            : "auth:account.delete.compactTitle",
        )}
        confirmText={t(
          busy ? "auth:account.delete.busy" : "auth:account.delete.action",
        )}
        confirmVariant="danger"
        confirmDisabled={busy || (!provider && !password)}
        cancelDisabled={busy && !waitingForDesktopProvider}
        message={
          <div className="space-y-3">
            <p className="sr-only">
              {t("auth:account.delete.identity", { email, server })}
            </p>
            <p aria-hidden="true" className="[overflow-wrap:anywhere]">
              <bdi className="block font-semibold text-text-primary">
                {email}
              </bdi>
              <bdi className="block text-sm text-text-muted">{server}</bdi>
            </p>
            {provider ? (
              <>
                <p>{t("auth:account.delete.message")}</p>
                <p className="text-xs text-text-muted">
                  {t("auth:account.delete.retention")}
                </p>
                <p>{t("auth:social.confirmDeletion")}</p>
              </>
            ) : (
              <>
                <p>{t("auth:account.delete.summary")}</p>
                <details>
                  <summary
                    tabIndex={0}
                    className="cursor-pointer text-sm underline underline-offset-4"
                  >
                    {t("auth:account.delete.detailsAction")}
                  </summary>
                  <div className="mt-2 space-y-2 text-sm text-text-secondary">
                    <p>{t("auth:account.delete.message")}</p>
                    <p>{t("auth:account.delete.retention")}</p>
                  </div>
                </details>
                <label
                  className="block text-sm"
                  htmlFor="delete-account-password"
                >
                  {t("auth:account.password.currentPlaceholder")}
                </label>
                <input
                  id="delete-account-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  disabled={busy}
                  onChange={(event) => setPassword(event.target.value)}
                  className="h-10 w-full rounded-lg border border-border-default bg-surface-card px-3 text-text-primary"
                />
              </>
            )}
            {error ? (
              <p role="alert" className="text-sm text-status-error-fg">
                {t(error)}
              </p>
            ) : null}
          </div>
        }
      />
    </>
  );
}
