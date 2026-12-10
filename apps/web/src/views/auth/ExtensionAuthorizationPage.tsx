import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { components } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import brandIcon from "../../../public/lumoralingo-icon-bubble.svg";
import { useAuth } from "../../context/AuthContext";
import {
  getRuntimeOrigin,
  isWebsiteAuthBackend,
} from "../../utils/runtimeOrigin";
import {
  getAccessToken,
  getAuthBaseUrl,
  getAuthSessionScope,
  getCurrentUserWithAdmission,
  subscribeAuthSessionScope,
} from "../../api/auth";
import { EmailVerificationGate } from "../../components/layout/EmailVerificationGate";
import {
  clearExtensionTransaction,
  extensionAuthorizationPath,
  extensionSignInPath,
  leaveForExtension,
  readExtensionTransaction,
  startExtensionTransaction,
  validateExtensionRedirect,
  type ExtensionTransaction,
} from "./extensionAuthorization";

const buttonClass =
  "flex min-h-12 min-w-32 items-center justify-center rounded-xl bg-action-primary-bg px-5 py-3 font-semibold text-text-inverse disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg focus-visible:ring-offset-2 [@media(max-height:360px)]:min-h-9 [@media(max-height:360px)]:rounded-lg [@media(max-height:360px)]:px-4 [@media(max-height:360px)]:py-1.5 [@media(max-height:360px)]:text-sm";
const cancelClass =
  "flex min-h-12 min-w-20 items-center justify-center rounded-xl border border-border px-4 py-2 text-sm font-medium text-text-secondary hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg [@media(max-height:360px)]:min-h-9 [@media(max-height:360px)]:rounded-lg [@media(max-height:360px)]:py-1.5";
const actionsClass =
  "ms-auto flex max-w-full flex-wrap items-center justify-end gap-3 [@media(max-height:360px)]:gap-2";
type Admission = Awaited<ReturnType<typeof getCurrentUserWithAdmission>>;

function AccountApproval({
  handle,
  transaction,
  onCancel,
}: {
  handle: string;
  transaction: ExtensionTransaction;
  onCancel: () => void;
}) {
  const auth = useAuth();
  const { t } = useI18n();
  const [admission, setAdmission] = useState<Admission | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const websiteAccount =
    isWebsiteAuthBackend(getAuthBaseUrl()) && !auth?.user?.isLocalProfile;

  useEffect(() => {
    let active = true;
    setAdmission(null);
    setFailed(false);
    if (!auth?.loading && auth?.isAuthenticated && websiteAccount) {
      void getCurrentUserWithAdmission()
        .then((result) => {
          if (active && result.isCurrent()) setAdmission(result);
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    }
    return () => {
      active = false;
      pending.current?.abort();
      pending.current = null;
    };
  }, [
    auth?.loading,
    auth?.isAuthenticated,
    auth?.user?.is_verified,
    websiteAccount,
    attempt,
  ]);

  const approve = async () => {
    if (busy || !admission?.user || !admission.isCurrent()) return;
    const controller = new AbortController();
    pending.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    setBusy(true);
    setFailed(false);
    try {
      if (
        !readExtensionTransaction(handle) ||
        !isWebsiteAuthBackend(getAuthBaseUrl())
      )
        throw new Error("Authorization expired");
      const token = await getAccessToken();
      if (!token || !admission.isCurrent()) throw new Error("Account changed");
      controller.signal.throwIfAborted();
      const response = await fetch(
        new URL("/api/auth/extension/authorize", getRuntimeOrigin()).href,
        {
          method: "POST",
          credentials: "omit",
          cache: "no-store",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ request_token: transaction.request_token }),
        },
      );
      if (!response.ok) throw new Error("Authorization failed");
      const result: components["schemas"]["ExtensionAuthorizationResult"] =
        await response.json();
      controller.signal.throwIfAborted();
      if (
        !admission.isCurrent() ||
        !isWebsiteAuthBackend(getAuthBaseUrl()) ||
        !readExtensionTransaction(handle)
      )
        return;
      const callback = validateExtensionRedirect(
        transaction,
        result.redirect_url,
      );
      clearExtensionTransaction(handle);
      leaveForExtension(callback);
    } catch {
      if (pending.current === controller) setFailed(true);
    } finally {
      window.clearTimeout(timeout);
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  };

  const cancelButton = (
    <button type="button" className={cancelClass} onClick={onCancel}>
      {t("common:actions.cancel")}
    </button>
  );

  if (auth?.loading)
    return (
      <div className="grid gap-3">
        <p role="status">{t("common:status.loading")}</p>
        {cancelButton}
      </div>
    );
  if (
    !auth?.isAuthenticated ||
    !websiteAccount ||
    (admission && !admission.user)
  ) {
    return (
      <div className="space-y-4">
        {!websiteAccount && (
          <p className="text-sm text-text-secondary">
            {t("auth:extension.serverMismatch")}
          </p>
        )}
        <div className={actionsClass}>
          {cancelButton}
          <Link className={buttonClass} to={extensionSignInPath(handle)}>
            {t("auth:login.actions.signIn")}
          </Link>
        </div>
      </div>
    );
  }
  if (
    admission?.user?.email_verification_required &&
    !admission.user.is_verified
  ) {
    return (
      <div className="grid gap-3">
        <EmailVerificationGate compact />
        {cancelButton}
      </div>
    );
  }
  return (
    <div className="space-y-3 [@media(max-height:360px)]:flex [@media(max-height:360px)]:flex-wrap [@media(max-height:360px)]:items-center [@media(max-height:360px)]:gap-x-4 [@media(max-height:360px)]:gap-y-2 [@media(max-height:360px)]:space-y-0">
      {admission?.user ? (
        <p className="break-all text-center font-semibold text-text-primary [@media(max-height:360px)]:min-w-0 [@media(max-height:360px)]:flex-1 [@media(max-height:360px)]:basis-32 [@media(max-height:360px)]:text-start [@media(max-height:360px)]:text-sm [@media(max-height:360px)]:font-medium [@media(max-height:360px)]:leading-5">
          {admission.user.email}
        </p>
      ) : (
        !failed && <p role="status">{t("common:status.loading")}</p>
      )}
      {failed && (
        <p
          role="alert"
          className="text-sm text-status-error-fg [@media(max-height:360px)]:basis-full"
        >
          {t("auth:extension.failed")}
        </p>
      )}
      <div className={actionsClass}>
        {cancelButton}
        {failed ? (
          <button
            className={buttonClass}
            disabled={busy}
            onClick={() => setAttempt((value) => value + 1)}
          >
            {t("common:actions.retry")}
          </button>
        ) : (
          <button
            className={buttonClass}
            disabled={busy || !admission?.user || !admission.isCurrent()}
            onClick={() => void approve()}
          >
            {busy ? t("common:status.loading") : t("auth:extension.connect")}
          </button>
        )}
      </div>
    </div>
  );
}

export default function ExtensionAuthorizationPage() {
  const { search, hash } = useLocation();
  const navigate = useNavigate();
  const { t } = useI18n();
  const scope = useSyncExternalStore(
    subscribeAuthSessionScope,
    getAuthSessionScope,
  );
  const [current, setCurrent] = useState<{
    handle: string;
    transaction: ExtensionTransaction;
  } | null>(null);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setInvalid(true);
    }, 15_000);
    const params = new URLSearchParams(search);
    setCurrent(null);
    setInvalid(false);
    if (window.self !== window.top) {
      setInvalid(true);
    } else if (params.has("transaction")) {
      const handle = params.get("transaction") ?? "";
      const transaction =
        params.size === 1 ? readExtensionTransaction(handle) : null;
      if (transaction) setCurrent({ handle, transaction });
      else setInvalid(true);
    } else {
      void startExtensionTransaction(search, controller.signal)
        .then((handle) => {
          if (!controller.signal.aborted)
            navigate(extensionAuthorizationPath(handle, hash), {
              replace: true,
            });
        })
        .catch(() => {
          if (!controller.signal.aborted) setInvalid(true);
        });
    }
    if (params.has("transaction")) window.clearTimeout(timeout);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [search, hash, navigate]);

  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(
      () => {
        clearExtensionTransaction(current.handle);
        setCurrent(null);
        setInvalid(true);
      },
      Math.max(0, current.transaction.expires_at * 1000 - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [current]);

  return (
    <main className="flex h-dvh flex-col items-center overflow-y-auto bg-surface-canvas p-4 text-text-primary [@media(max-height:360px)]:p-3">
      <section
        className="my-auto w-full max-w-md shrink-0 space-y-3 rounded-2xl border border-border bg-surface-card p-5 shadow-lg [@media(max-height:360px)]:max-w-none [@media(max-height:360px)]:space-y-2 [@media(max-height:360px)]:rounded-none [@media(max-height:360px)]:border-0 [@media(max-height:360px)]:bg-transparent [@media(max-height:360px)]:p-0 [@media(max-height:360px)]:shadow-none"
        aria-labelledby="extension-authorization-title"
      >
        <header className="flex items-center gap-3 [@media(max-height:360px)]:gap-2">
          <img
            src={brandIcon}
            alt=""
            className="h-10 w-10 shrink-0 [@media(max-height:360px)]:h-6 [@media(max-height:360px)]:w-6"
          />
          <h1
            id="extension-authorization-title"
            className="min-w-0 font-serif text-xl font-bold leading-6 [@media(max-height:360px)]:text-base [@media(max-height:360px)]:leading-5"
          >
            {t("auth:extension.title")}
          </h1>
        </header>
        {invalid ? (
          <p role="alert" className="text-sm text-status-error-fg">
            {t("auth:extension.invalid")}
          </p>
        ) : current ? (
          <>
            <p className="text-sm leading-5 text-text-secondary [@media(max-height:360px)]:text-xs [@media(max-height:360px)]:leading-4">
              {t("auth:extension.permissions")}
            </p>
            <AccountApproval
              key={scope ?? "anonymous"}
              handle={current.handle}
              transaction={current.transaction}
              onCancel={() => {
                clearExtensionTransaction(current.handle);
                leaveForExtension(current.transaction.cancel_url);
              }}
            />
          </>
        ) : (
          <p role="status" className="text-center text-sm">
            {t("common:status.loading")}
          </p>
        )}
      </section>
    </main>
  );
}
