import {
  type ChangeEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ArrowLeftRight,
  Camera,
  Key,
  LogIn,
  LogOut,
  Trash2,
  User,
  UserPlus,
} from "lucide-react";

import {
  activateAccountById,
  changePassword,
  getCurrentUser,
  removeAccountById,
  uploadAvatar,
} from "../../api/auth";
import {
  readAccountRegistry,
  type AccountProfile,
} from "../../auth/accountProfiles";
import { useAuth } from "../../context/AuthContext";
import { buildAddAccountLoginPath } from "../../views/auth/loginRouteMode";
import { ConfirmDialog } from "../ui";
import { authService, MAX_AVATAR_FILE_BYTES } from "@noquitlingo/api";
import {
  getServerHostLabel,
  isLocalServerAddress,
  useCacheAdmission,
} from "@noquitlingo/shared";
import { useProtectedAvatarUrl } from "../../hooks/useProtectedAvatarUrl";
import { useDesktopSessionRecovery } from "../../hooks/useDesktopSessionRecovery";
import { EmailVerificationStatus } from "./EmailVerificationCard";
import { getWebClientCache } from "../../lib/webClientCache";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

type AccountMenuMode = "menu" | "settings";

type AvatarSelection = {
  id: number;
  controller: AbortController;
  isCurrent: () => boolean;
  uploading: boolean;
};

export function AccountMenu({ mode = "menu" }: { mode?: AccountMenuMode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { available: canRenewSession, openRecovery } =
    useDesktopSessionRecovery();
  const { t, formatMessage } = useI18n();
  const {
    user,
    logout,
    setUser,
    restoreRetainedLocalAccess,
    revalidateUserProfile,
  } = useAuth() as {
    user?: {
      username?: string;
      email?: string;
      avatar_url?: string | null;
      isLocalProfile?: boolean;
      is_verified?: boolean;
      passwordless_provider?: "google" | "apple" | null;
    } | null;
    logout: () => Promise<void>;
    setUser: (nextUser: unknown | null) => void;
    restoreRetainedLocalAccess: () => Promise<boolean>;
    revalidateUserProfile: () => Promise<void>;
  };
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isSwitchingAccount, setIsSwitchingAccount] = useState(false);
  const [removingAccountId, setRemovingAccountId] = useState<string | null>(
    null,
  );
  const [accountPendingRemoval, setAccountPendingRemoval] =
    useState<AccountProfile | null>(null);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordMessage, setPasswordMessage] =
    useState<MessageDescriptor | null>(null);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<AccountProfile[]>([]);
  const cache = getWebClientCache();
  const admission = useCacheAdmission(cache);
  const [avatarRuntime, setAvatarRuntime] = useState(() => ({
    isCurrent: authService.captureRuntimeGuard(),
    generation: 0,
  }));
  if (!avatarRuntime.isCurrent()) {
    setAvatarRuntime({
      isCurrent: authService.captureRuntimeGuard(),
      generation: avatarRuntime.generation + 1,
    });
  }
  const avatarOwnerRef = useRef<{
    isCurrent: () => boolean;
    selection: AvatarSelection | null;
  } | null>(null);
  const [avatarSelection, setAvatarSelection] =
    useState<AvatarSelection | null>(null);
  const [avatarStatus, setAvatarStatus] = useState<{
    selection: AvatarSelection;
    uploading: boolean;
    message: MessageDescriptor | null;
  } | null>(null);
  const currentAvatarStatus = avatarStatus?.selection.isCurrent()
    ? avatarStatus
    : null;
  const isUploadingAvatar = currentAvatarStatus?.uploading ?? false;
  const avatarMessage = currentAvatarStatus?.message;
  const [accountMessage, setAccountMessage] =
    useState<MessageDescriptor | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  const userName =
    user?.username || user?.email?.split("@")[0] || t("auth:account.learner");
  const userEmail = user?.email || "";

  const refreshAccounts = () => {
    const registry = readAccountRegistry();
    setAccounts(registry.accounts);
    setActiveAccountId(registry.activeAccountId);
  };

  const getServerTag = (serverAddress: string) =>
    isLocalServerAddress(serverAddress)
      ? t("auth:account.serverTag.local")
      : t("auth:account.serverTag.remote");

  useEffect(() => {
    refreshAccounts();
  }, []);

  const activeAccount =
    accounts.find((item) => item.id === activeAccountId) || null;
  const switchableAccounts = accounts.filter(
    (item) => item.id !== activeAccountId,
  );
  const menuUserName =
    userName === t("auth:account.learner") && activeAccount?.email
      ? activeAccount.email.split("@")[0]
      : userName;
  const menuUserEmail = userEmail || activeAccount?.email || "";
  const showMenuUserEmail =
    Boolean(menuUserEmail) && menuUserEmail !== menuUserName;
  const profileInitial = (activeAccount?.email ||
    userName ||
    userEmail ||
    "L")[0].toUpperCase();
  const activeServerLabel = activeAccount
    ? getServerHostLabel(
        activeAccount.backendBaseUrl,
        t("auth:account.unknownServer"),
      )
    : t("auth:account.noServerSelected");
  const avatarUrl = useProtectedAvatarUrl(user?.avatar_url);
  const canEditAvatar = user?.isLocalProfile !== true;

  useEffect(() => {
    let retired = false;
    const owner = {
      selection: null as AvatarSelection | null,
      isCurrent: () =>
        !retired &&
        canEditAvatar &&
        Boolean(admission.scope) &&
        cache.getAdmission() === admission &&
        avatarRuntime.isCurrent(),
    };
    avatarOwnerRef.current = owner;
    const retire = () => {
      retired = true;
      owner.selection?.controller.abort();
      if (avatarOwnerRef.current === owner) avatarOwnerRef.current = null;
    };
    const unsubscribe = cache.subscribe(() => {
      if (!owner.isCurrent()) retire();
    });
    return () => {
      unsubscribe();
      retire();
    };
  }, [cache, admission, avatarRuntime, canEditAvatar]);

  const handlePickAvatar = () => {
    const owner = avatarOwnerRef.current;
    if (!owner?.isCurrent() || owner.selection?.uploading) return;
    owner.selection?.controller.abort();
    const controller = new AbortController();
    const selection: AvatarSelection = {
      id: (owner.selection?.id ?? 0) + 1,
      controller,
      uploading: false,
      isCurrent: () =>
        owner.isCurrent() &&
        owner.selection === selection &&
        !controller.signal.aborted,
    };
    owner.selection = selection;
    setAvatarStatus(null);
    setAvatarSelection(selection);
  };

  useLayoutEffect(() => {
    // Each picker uses a new committed input. A late change event from a retired
    // dialog cannot borrow another selection, even within the same account.
    if (avatarSelection?.isCurrent()) avatarInputRef.current?.click();
  }, [avatarSelection]);

  const handleAddAccount = () => {
    navigate(buildAddAccountLoginPath(), {
      state: {
        returnTo: `${location.pathname}${location.search}${location.hash}`,
      },
    });
  };

  const handleLogout = async () => {
    if (isLoggingOut || isSwitchingAccount || removingAccountId) {
      return;
    }

    setIsLoggingOut(true);
    setAccountMessage(null);
    try {
      await logout();
    } catch (error) {
      const feedback = resolveWebActionFailure(
        error,
        {
          title: t("auth:account.errors.logoutTitle"),
          message: t("auth:account.errors.logoutMessage"),
          titleDescriptor: describeMessage("auth:account.errors.logoutTitle"),
          messageDescriptor: describeMessage(
            "auth:account.errors.logoutMessage",
          ),
        },
        { operation: "account.logout" },
      );
      setAccountMessage(feedback.messageDescriptor);
    } finally {
      setIsLoggingOut(false);
    }
  };

  const handleSwitchAccount = async (account: AccountProfile) => {
    if (isSwitchingAccount || isLoggingOut) {
      return;
    }

    const previousActiveAccountId = activeAccountId;
    setIsSwitchingAccount(true);
    setAccountMessage(null);
    try {
      activateAccountById(account.id);
      if (await restoreRetainedLocalAccess()) {
        refreshAccounts();
        navigate("/nav");
        return;
      }
      const nextUser = await getCurrentUser();
      if (!nextUser) {
        setUser(null);
        navigate("/login");
        return;
      }

      setUser(nextUser);
      refreshAccounts();
      navigate(0);
    } catch (error) {
      const feedback = resolveWebActionFailure(
        error,
        {
          title: t("auth:account.errors.switchTitle"),
          message: t("auth:account.errors.switchMessage"),
          titleDescriptor: describeMessage("auth:account.errors.switchTitle"),
          messageDescriptor: describeMessage(
            "auth:account.errors.switchMessage",
          ),
        },
        { operation: "account.switch" },
      );
      setAccountMessage(feedback.messageDescriptor);
      if (previousActiveAccountId) {
        activateAccountById(previousActiveAccountId);
      }
      refreshAccounts();
    } finally {
      setIsSwitchingAccount(false);
    }
  };

  const handleRemoveAccount = async (account: AccountProfile) => {
    if (isSwitchingAccount || isLoggingOut || removingAccountId) {
      return;
    }

    const deletingActive = account.id === activeAccountId;
    setRemovingAccountId(account.id);
    setAccountMessage(null);
    if (deletingActive) {
      setIsLoggingOut(true);
    }

    try {
      if (deletingActive) {
        try {
          await logout();
        } catch (error) {
          reportWebActionFailure(error, {
            operation: "account.remove.logout",
            severity: "warning",
          });
        }
      }

      const registry = removeAccountById(account.id);
      refreshAccounts();

      if (!deletingActive) {
        return;
      }

      if (!registry.activeAccountId) {
        setUser(null);
        navigate("/login", { replace: true });
        return;
      }

      if (await restoreRetainedLocalAccess()) {
        navigate("/nav", { replace: true });
        return;
      }
      const nextUser = await getCurrentUser();
      if (!nextUser) {
        setUser(null);
        navigate("/login", { replace: true });
        return;
      }

      setUser(nextUser);
      navigate(0);
    } catch (error) {
      const feedback = resolveWebActionFailure(
        error,
        {
          title: t("auth:account.errors.removeTitle"),
          message: t("auth:account.errors.removeMessage"),
          titleDescriptor: describeMessage("auth:account.errors.removeTitle"),
          messageDescriptor: describeMessage(
            "auth:account.errors.removeMessage",
          ),
        },
        { operation: "account.remove" },
      );
      setAccountMessage(feedback.messageDescriptor);
      refreshAccounts();
    } finally {
      setRemovingAccountId(null);
      if (deletingActive) {
        setIsLoggingOut(false);
      }
    }
  };

  const handleChangePassword = async () => {
    if (isChangingPassword) return;
    if (!currentPassword || !newPassword) {
      setPasswordMessage(describeMessage("auth:account.password.bothRequired"));
      return;
    }
    if (newPassword.length < 8) {
      setPasswordMessage(describeMessage("auth:account.password.tooShort"));
      return;
    }

    setIsChangingPassword(true);
    setPasswordMessage(null);
    try {
      await changePassword(currentPassword, newPassword);
      setAccountMessage(describeMessage("auth:account.password.updated"));
      setCurrentPassword("");
      setNewPassword("");
      setPasswordDialogOpen(false);
    } catch (error) {
      const feedback = resolveWebActionFailure(
        error,
        {
          title: t("auth:account.errors.passwordTitle"),
          message: t("auth:account.errors.passwordMessage"),
          titleDescriptor: describeMessage("auth:account.errors.passwordTitle"),
          messageDescriptor: describeMessage(
            "auth:account.errors.passwordMessage",
          ),
        },
        { operation: "account.password.change" },
      );
      setPasswordMessage(feedback.messageDescriptor);
    } finally {
      setIsChangingPassword(false);
    }
  };

  const handleAvatarFileChange = async (
    event: ChangeEvent<HTMLInputElement>,
    selection: AvatarSelection | null,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (
      !file ||
      event.target !== avatarInputRef.current ||
      !selection?.isCurrent() ||
      selection.uploading
    )
      return;
    if (file.size > MAX_AVATAR_FILE_BYTES) {
      setAvatarStatus({
        selection,
        uploading: false,
        message: describeMessage("auth:account.avatar.tooLarge"),
      });
      return;
    }

    selection.uploading = true;
    setAvatarStatus({ selection, uploading: true, message: null });
    try {
      const formData = new FormData();
      formData.append("file", file);
      const nextUser = await uploadAvatar(formData, {
        signal: selection.controller.signal,
      });
      if (selection.isCurrent()) setUser(nextUser);
    } catch (error) {
      if (!selection.isCurrent()) return;
      const feedback = resolveWebActionFailure(
        error,
        {
          title: t("auth:account.errors.avatarTitle"),
          message: t("auth:account.errors.avatarMessage"),
          titleDescriptor: describeMessage("auth:account.errors.avatarTitle"),
          messageDescriptor: describeMessage(
            "auth:account.errors.avatarMessage",
          ),
        },
        { operation: "account.avatar.update" },
      );
      setAvatarStatus({
        selection,
        uploading: true,
        message: feedback.messageDescriptor,
      });
    } finally {
      if (selection.isCurrent()) {
        selection.uploading = false;
        setAvatarStatus((status) =>
          status?.selection === selection
            ? { ...status, uploading: false }
            : status,
        );
      }
    }
  };

  const itemClass =
    mode === "settings"
      ? "rounded-xl border border-border-default bg-surface-raised/70 px-3 py-3"
      : "rounded-xl px-3 py-2";

  if (mode === "settings") {
    return (
      <div className="space-y-8">
        <div className="flex flex-col items-center text-center md:flex-row md:items-center md:gap-4 md:text-start">
          <button
            type="button"
            aria-label={t("auth:account.avatar.label")}
            disabled={!canEditAvatar || isUploadingAvatar}
            onClick={handlePickAvatar}
            className="group relative flex h-20 w-20 shrink-0 items-center justify-center rounded-full bg-text-primary text-2xl font-bold text-text-inverse disabled:cursor-default md:h-16 md:w-16 md:text-xl"
          >
            {avatarUrl ? (
              <img
                alt=""
                src={avatarUrl}
                className="h-full w-full rounded-full object-cover"
              />
            ) : (
              profileInitial
            )}
            {canEditAvatar ? (
              <span className="absolute -bottom-0.5 -end-1 flex h-7 w-7 items-center justify-center rounded-full border border-border-default bg-surface-card text-text-primary shadow-sm transition-colors group-hover:bg-surface-raisedHover">
                {isUploadingAvatar ? (
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border border-border-default border-t-action-primary-bg" />
                ) : (
                  <Camera className="h-3.5 w-3.5" />
                )}
              </span>
            ) : null}
          </button>
          {canEditAvatar ? (
            <input
              key={`${admission.epoch}:${avatarRuntime.generation}:${avatarSelection?.id ?? 0}`}
              ref={avatarInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(event) =>
                void handleAvatarFileChange(event, avatarSelection)
              }
            />
          ) : null}
          <div className="min-w-0 max-w-full md:flex-1">
            <p className="mt-4 max-w-full truncate text-lg font-semibold text-text-primary md:mt-0">
              {userName ||
                activeAccount?.email ||
                t("auth:account.noActiveSession")}
            </p>
            {userEmail ? (
              <div className="mt-1 flex min-h-9 max-w-full items-center justify-center gap-1 md:justify-start">
                <p
                  className="min-w-0 truncate text-sm text-text-secondary"
                  dir="auto"
                >
                  {userEmail}
                </p>
                {canEditAvatar &&
                typeof user?.is_verified === "boolean" &&
                admission.scope ? (
                  <EmailVerificationStatus
                    key={`${admission.scope}:${avatarRuntime.generation}`}
                    scope={admission.scope}
                    email={userEmail}
                    verified={user.is_verified}
                    onVerified={revalidateUserProfile}
                  />
                ) : null}
              </div>
            ) : null}
            <p className="mt-1 max-w-full truncate text-sm text-text-muted">
              {activeServerLabel}
            </p>
            {canEditAvatar && isUploadingAvatar ? (
              <p className="mt-2 text-xs text-text-muted md:mt-1">
                {t("auth:account.avatar.uploading")}
              </p>
            ) : null}
            {avatarMessage ? (
              <p
                role="alert"
                className="mt-2 text-xs text-status-error-fg md:mt-1"
              >
                {formatMessage(avatarMessage)}
              </p>
            ) : null}
          </div>
        </div>

        {accountMessage ? (
          <p
            role="status"
            className="rounded-xl border border-border-default bg-surface-card px-3 py-2 text-sm text-text-secondary"
          >
            {formatMessage(accountMessage)}
          </p>
        ) : null}

        {switchableAccounts.length > 0 ? (
          <section>
            <h3 className="mb-4 text-lg font-serif font-bold text-text-primary">
              {t("auth:account.sections.savedAccounts")}
            </h3>
            <div className="overflow-hidden rounded-xl border border-border-default bg-surface-card">
              <div className="divide-y divide-border-default">
                {switchableAccounts.map((account) => {
                  const isRemovingThis = removingAccountId === account.id;
                  const switching = isSwitchingAccount;
                  return (
                    <div
                      key={account.id}
                      className="flex items-center gap-3 px-3 py-4 transition-colors hover:bg-surface-raisedHover"
                    >
                      <button
                        type="button"
                        onClick={() => void handleSwitchAccount(account)}
                        disabled={
                          isSwitchingAccount || Boolean(removingAccountId)
                        }
                        className="min-w-0 flex-1 cursor-pointer text-start disabled:cursor-not-allowed disabled:opacity-60"
                        aria-label={t("auth:account.actions.switchTo", {
                          email: account.email,
                        })}
                      >
                        <p className="truncate text-sm font-semibold text-text-primary">
                          {account.email}
                        </p>
                        <p className="mt-1 truncate text-xs text-text-muted">
                          {switching
                            ? t("auth:account.actions.switching")
                            : getServerHostLabel(
                                account.backendBaseUrl,
                                t("auth:account.unknownServer"),
                              )}
                        </p>
                      </button>
                      <ArrowLeftRight className="h-4 w-4 shrink-0 text-text-muted" />
                      <button
                        type="button"
                        onClick={() => setAccountPendingRemoval(account)}
                        disabled={Boolean(removingAccountId)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-status-error-fg/10 hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label={t(
                          "auth:account.actions.removeNamedFromDevice",
                          { email: account.email },
                        )}
                        title={t("auth:account.actions.removeFromDevice")}
                      >
                        {isRemovingThis ? (
                          <span className="h-3.5 w-3.5 rounded-full border border-border-default border-t-action-primary-bg animate-spin" />
                        ) : (
                          <Trash2 className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        ) : null}

        <section>
          <h3 className="mb-4 text-lg font-serif font-bold text-text-primary">
            {t("auth:account.sections.accountActions")}
          </h3>
          <div className="divide-y divide-border-default">
            {canRenewSession && (
              <button
                type="button"
                onClick={openRecovery}
                className="flex w-full cursor-pointer items-center gap-3 py-3 text-start text-sm font-medium text-text-primary transition-colors hover:text-action-primary-bg"
              >
                <LogIn className="h-4 w-4 shrink-0 text-text-muted" />
                {t("auth:session.signInAgain")}
              </button>
            )}
            {!user?.passwordless_provider && (
              <button
                type="button"
                onClick={() => setPasswordDialogOpen(true)}
                className="flex w-full cursor-pointer items-center justify-between py-3 text-start text-text-primary transition-colors hover:text-action-primary-bg"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <Key className="h-4 w-4 shrink-0 text-text-muted" />
                  <span className="truncate text-sm font-medium">
                    {t("auth:account.actions.changePassword")}
                  </span>
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={handleAddAccount}
              disabled={
                isSwitchingAccount || isLoggingOut || Boolean(removingAccountId)
              }
              className="flex w-full cursor-pointer items-center justify-between py-3 text-start text-text-primary transition-colors hover:text-action-primary-bg disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="flex min-w-0 items-center gap-3">
                <UserPlus className="h-4 w-4 shrink-0 text-text-muted" />
                <span className="truncate text-sm font-medium">
                  {t("auth:account.actions.addAccount")}
                </span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              disabled={isLoggingOut}
              className="flex w-full cursor-pointer items-center justify-between py-3 text-start text-text-primary transition-colors hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="flex min-w-0 items-center gap-3">
                <LogOut className="h-4 w-4 shrink-0 text-text-muted" />
                <span className="truncate text-sm font-medium">
                  {isLoggingOut
                    ? t("auth:account.actions.loggingOut")
                    : t("auth:account.actions.logOut")}
                </span>
              </span>
            </button>
          </div>
        </section>

        <ConfirmDialog
          isOpen={passwordDialogOpen}
          onClose={() => setPasswordDialogOpen(false)}
          title={t("auth:account.actions.changePassword")}
          message={
            <div className="space-y-3">
              <input
                type="password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                placeholder={t("auth:account.password.currentPlaceholder")}
                className="h-10 w-full rounded-lg border border-border-default bg-surface-card px-3 text-sm text-text-primary outline-none"
              />
              <input
                type="password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                placeholder={t("auth:account.password.newPlaceholder")}
                className="h-10 w-full rounded-lg border border-border-default bg-surface-card px-3 text-sm text-text-primary outline-none"
              />
              {passwordMessage ? (
                <p className="text-xs text-text-muted">
                  {formatMessage(passwordMessage)}
                </p>
              ) : null}
            </div>
          }
          confirmText={
            isChangingPassword
              ? t("auth:account.password.updating")
              : t("auth:account.password.update")
          }
          confirmDisabled={isChangingPassword}
          onConfirm={() => {
            void handleChangePassword();
          }}
        />

        <ConfirmDialog
          isOpen={accountPendingRemoval !== null}
          onClose={() => setAccountPendingRemoval(null)}
          title={t("auth:account.remove.title")}
          message={t("auth:account.remove.message", {
            email: accountPendingRemoval?.email ?? "",
          })}
          confirmText={t("auth:account.actions.remove")}
          confirmVariant="danger"
          confirmDisabled={Boolean(removingAccountId)}
          onConfirm={() => {
            if (!accountPendingRemoval) {
              return;
            }

            const account = accountPendingRemoval;
            setAccountPendingRemoval(null);
            void handleRemoveAccount(account);
          }}
        />
      </div>
    );
  }

  return (
    <div>
      <div className={itemClass}>
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-action-primary-bg text-text-inverse">
            {avatarUrl ? (
              <img
                alt=""
                src={avatarUrl}
                className="h-full w-full object-cover"
              />
            ) : (
              <User className="h-4 w-4" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-text-primary">
              {menuUserName}
            </p>
            {showMenuUserEmail ? (
              <p className="mt-0.5 truncate text-xs text-text-muted">
                {menuUserEmail}
              </p>
            ) : null}
            {activeAccount ? (
              <p className="mt-1 truncate text-[10px] font-mono uppercase tracking-wide text-text-muted">
                {getServerTag(activeAccount.backendBaseUrl)} -{" "}
                {getServerHostLabel(
                  activeAccount.backendBaseUrl,
                  t("auth:account.unknownServer"),
                )}
              </p>
            ) : null}
          </div>
          {activeAccount ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => void handleLogout()}
              disabled={
                isLoggingOut || isSwitchingAccount || Boolean(removingAccountId)
              }
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-cardHover hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-50"
              aria-label={t("auth:account.actions.logOut")}
              title={t("auth:account.actions.logOut")}
            >
              {isLoggingOut || removingAccountId === activeAccount.id ? (
                <span className="h-3.5 w-3.5 rounded-full border border-border-default border-t-action-primary-bg animate-spin" />
              ) : (
                <LogOut className="h-4 w-4" />
              )}
            </button>
          ) : null}
        </div>
      </div>

      {accountMessage ? (
        <p role="alert" className="px-3 py-2 text-xs text-status-error-fg">
          {formatMessage(accountMessage)}
        </p>
      ) : null}

      {switchableAccounts.length > 0 ? (
        <div className="mt-2 border-t border-border-default pt-2">
          <p className="px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-text-muted">
            {t("auth:account.sections.switchAccount")}
          </p>

          <div className="max-h-40 overflow-y-auto">
            {switchableAccounts.map((account) => {
              const isRemovingThis = removingAccountId === account.id;
              return (
                <div
                  key={account.id}
                  className="mt-1 inline-flex w-full items-center gap-1 rounded-xl px-2 py-1"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleSwitchAccount(account)}
                    disabled={isSwitchingAccount || Boolean(removingAccountId)}
                    className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm text-text-primary transition-colors duration-200 hover:bg-surface-cardHover disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <ArrowLeftRight className="h-4 w-4 text-text-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">
                        {account.email}
                      </span>
                      <span className="block truncate text-[10px] font-mono uppercase tracking-wide text-text-muted">
                        {getServerTag(account.backendBaseUrl)} -{" "}
                        {getServerHostLabel(
                          account.backendBaseUrl,
                          t("auth:account.unknownServer"),
                        )}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setAccountPendingRemoval(account)}
                    disabled={Boolean(removingAccountId)}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-cardHover hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={t(
                      "auth:account.actions.removeNamedFromDevice",
                      { email: account.email },
                    )}
                    title={t("auth:account.actions.removeFromDevice")}
                  >
                    {isRemovingThis ? (
                      <span className="h-3.5 w-3.5 rounded-full border border-border-default border-t-action-primary-bg animate-spin" />
                    ) : (
                      <Trash2 className="h-4 w-4" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {canRenewSession && (
        <button
          type="button"
          role="menuitem"
          onClick={openRecovery}
          className="inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-text-primary transition-colors hover:bg-surface-cardHover"
        >
          <LogIn className="h-4 w-4" />
          {t("auth:session.signInAgain")}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={handleAddAccount}
        disabled={
          isSwitchingAccount || isLoggingOut || Boolean(removingAccountId)
        }
        className="inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-text-primary transition-colors duration-200 hover:bg-surface-cardHover disabled:cursor-not-allowed disabled:opacity-60"
      >
        <UserPlus className="h-4 w-4" />
        <span>{t("auth:account.actions.addAccountCompact")}</span>
      </button>
      {activeAccount ? (
        <button
          type="button"
          role="menuitem"
          onClick={() => setAccountPendingRemoval(activeAccount)}
          disabled={
            isSwitchingAccount || isLoggingOut || Boolean(removingAccountId)
          }
          aria-label={t("auth:account.actions.removeActiveFromDevice")}
          className="inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm text-text-muted transition-colors hover:bg-surface-cardHover hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Trash2 className="h-4 w-4" />
          <span>{t("auth:account.actions.removeFromDevice")}</span>
        </button>
      ) : null}
      <ConfirmDialog
        isOpen={accountPendingRemoval !== null}
        onClose={() => setAccountPendingRemoval(null)}
        title={t("auth:account.remove.title")}
        message={t("auth:account.remove.message", {
          email: accountPendingRemoval?.email ?? "",
        })}
        confirmText={t("auth:account.actions.remove")}
        confirmVariant="danger"
        confirmDisabled={Boolean(removingAccountId)}
        onConfirm={() => {
          if (!accountPendingRemoval) {
            return;
          }

          const account = accountPendingRemoval;
          setAccountPendingRemoval(null);
          void handleRemoveAccount(account);
        }}
      />
    </div>
  );
}
