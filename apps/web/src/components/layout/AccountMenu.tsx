import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeftRight,
  Camera,
  Key,
  LogOut,
  Trash2,
  User,
  UserPlus,
} from "lucide-react";

import {
  activateAccountById,
  changePassword,
  getCurrentUser,
  initializeAuthBaseUrlFromStorage,
  uploadAvatar,
} from "../../api/auth";
import {
  readAccountRegistry,
  removeAccountProfile,
  type AccountProfile,
} from "../../auth/accountProfiles";
import { useAuth } from "../../context/AuthContext";
import { buildAddAccountLoginPath } from "../../views/auth/loginRouteMode";
import { ConfirmDialog } from "../ui";
import { MAX_AVATAR_FILE_BYTES } from "@lumoralingo/api";
import { getServerHostLabel, isLocalServerAddress } from "@lumoralingo/shared";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

type AccountMenuMode = "menu" | "settings";

export function AccountMenu({ mode = "menu" }: { mode?: AccountMenuMode }) {
  const navigate = useNavigate();
  const { user, logout, setUser } = useAuth() as {
    user?: {
      username?: string;
      email?: string;
      avatar_url?: string | null;
      isLocalProfile?: boolean;
    } | null;
    logout: () => Promise<void>;
    setUser: (nextUser: unknown | null) => void;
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
  const [passwordMessage, setPasswordMessage] = useState("");
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<AccountProfile[]>([]);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const [avatarMessage, setAvatarMessage] = useState("");
  const [accountMessage, setAccountMessage] = useState("");
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  const userName = user?.username || user?.email?.split("@")[0] || "Learner";
  const userEmail = user?.email || "";

  const refreshAccounts = () => {
    const registry = readAccountRegistry();
    setAccounts(registry.accounts);
    setActiveAccountId(registry.activeAccountId);
  };

  const getServerTag = (serverAddress: string): "Local" | "Remote" =>
    isLocalServerAddress(serverAddress) ? "Local" : "Remote";

  useEffect(() => {
    refreshAccounts();
  }, []);

  const activeAccount =
    accounts.find((item) => item.id === activeAccountId) || null;
  const switchableAccounts = accounts.filter(
    (item) => item.id !== activeAccountId,
  );
  const menuUserName =
    userName === "Learner" && activeAccount?.email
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
    ? getServerHostLabel(activeAccount.backendBaseUrl, "Unknown server")
    : "No server selected";
  const avatarUrl = user?.avatar_url
    ? resolveBackendResourceUrl(user.avatar_url, {
        accessTokenFallback: "never",
      })
    : "";
  const canEditAvatar = user?.isLocalProfile !== true;

  const handleAddAccount = () => {
    navigate(buildAddAccountLoginPath());
  };

  const handleLogout = async () => {
    if (isLoggingOut) {
      return;
    }

    setIsLoggingOut(true);
    setAccountMessage("");
    try {
      await logout();
    } catch (error) {
      const feedback = resolveWebActionFailure(
        error,
        {
          title: "Couldn't log out",
          message: "We couldn't log you out. Your session is still active.",
        },
        { operation: "account.logout" },
      );
      setAccountMessage(feedback.message);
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
    setAccountMessage("");
    try {
      activateAccountById(account.id);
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
          title: "Account not switched",
          message:
            "We couldn't switch accounts. Your previous account is still active.",
        },
        { operation: "account.switch" },
      );
      setAccountMessage(feedback.message);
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
    setAccountMessage("");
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

      const registry = removeAccountProfile(account.id);
      initializeAuthBaseUrlFromStorage();
      refreshAccounts();

      if (!deletingActive) {
        return;
      }

      if (!registry.activeAccountId) {
        setUser(null);
        navigate("/login", { replace: true });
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
          title: "Account not removed",
          message: "We couldn't remove this saved account. Try again.",
        },
        { operation: "account.remove" },
      );
      setAccountMessage(feedback.message);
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
      setPasswordMessage("Enter both current and new password.");
      return;
    }
    if (newPassword.length < 8) {
      setPasswordMessage("New password must be at least 8 characters.");
      return;
    }

    setIsChangingPassword(true);
    setPasswordMessage("");
    try {
      await changePassword(currentPassword, newPassword);
      setAccountMessage("Password updated.");
      setCurrentPassword("");
      setNewPassword("");
      setPasswordDialogOpen(false);
    } catch (error) {
      const feedback = resolveWebActionFailure(
        error,
        {
          title: "Password not updated",
          message: "We couldn't update your password. Check it and try again.",
        },
        { operation: "account.password.change" },
      );
      setPasswordMessage(feedback.message);
    } finally {
      setIsChangingPassword(false);
    }
  };

  const handleAvatarFileChange = async (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || isUploadingAvatar || !canEditAvatar) return;
    if (file.size > MAX_AVATAR_FILE_BYTES) {
      setAvatarMessage("Choose an image that is 5 MB or smaller.");
      return;
    }

    setIsUploadingAvatar(true);
    setAvatarMessage("");
    try {
      const formData = new FormData();
      formData.append("file", file);
      const nextUser = await uploadAvatar(formData);
      setUser(nextUser);
    } catch (error) {
      const feedback = resolveWebActionFailure(
        error,
        {
          title: "Profile picture not updated",
          message:
            "We couldn't update your profile picture. Try another image.",
        },
        { operation: "account.avatar.update" },
      );
      setAvatarMessage(feedback.message);
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const itemClass =
    mode === "settings"
      ? "rounded-xl border border-border-default bg-surface-raised/70 px-3 py-3"
      : "rounded-xl px-3 py-2";

  if (mode === "settings") {
    return (
      <div className="space-y-8">
        <div className="flex flex-col items-center text-center md:flex-row md:items-center md:gap-4 md:text-left">
          <button
            type="button"
            aria-label="Account avatar"
            disabled={!canEditAvatar || isUploadingAvatar}
            onClick={() => avatarInputRef.current?.click()}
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
              <span className="absolute -bottom-0.5 -right-1 flex h-7 w-7 items-center justify-center rounded-full border border-border-default bg-surface-raised text-text-primary shadow-sm transition-colors group-hover:bg-surface-card">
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
              ref={avatarInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(event) => void handleAvatarFileChange(event)}
            />
          ) : null}
          <div className="min-w-0 max-w-full md:flex-1">
            <p className="mt-4 max-w-full truncate text-lg font-semibold text-text-primary md:mt-0">
              {userName || activeAccount?.email || "No active session"}
            </p>
            <p className="mt-1 max-w-full truncate text-sm text-text-muted">
              {activeServerLabel}
            </p>
            {canEditAvatar && isUploadingAvatar ? (
              <p className="mt-2 text-xs text-text-muted md:mt-1">
                Uploading profile picture...
              </p>
            ) : null}
            {avatarMessage ? (
              <p
                role="alert"
                className="mt-2 text-xs text-status-error-fg md:mt-1"
              >
                {avatarMessage}
              </p>
            ) : null}
          </div>
        </div>

        {accountMessage ? (
          <p
            role="status"
            className="rounded-xl border border-border-default bg-surface-raised px-3 py-2 text-sm text-text-secondary"
          >
            {accountMessage}
          </p>
        ) : null}

        {switchableAccounts.length > 0 ? (
          <section>
            <h3 className="mb-4 text-lg font-serif font-bold text-text-primary">
              Saved Accounts
            </h3>
            <div className="overflow-hidden rounded-xl border border-border-default bg-surface-raised/70">
              <div className="divide-y divide-border-default">
                {switchableAccounts.map((account) => {
                  const isRemovingThis = removingAccountId === account.id;
                  const switching = isSwitchingAccount;
                  return (
                    <div
                      key={account.id}
                      className="flex items-center gap-3 px-3 py-4"
                    >
                      <button
                        type="button"
                        onClick={() => void handleSwitchAccount(account)}
                        disabled={
                          isSwitchingAccount || Boolean(removingAccountId)
                        }
                        className="min-w-0 flex-1 cursor-pointer text-left disabled:cursor-not-allowed disabled:opacity-60"
                        aria-label={`Switch to ${account.email}`}
                      >
                        <p className="truncate text-sm font-semibold text-text-primary">
                          {account.email}
                        </p>
                        <p className="mt-1 truncate text-xs text-text-muted">
                          {switching
                            ? "Switching..."
                            : getServerHostLabel(
                                account.backendBaseUrl,
                                "Unknown server",
                              )}
                        </p>
                        <p className="mt-1 truncate text-xs text-text-muted">
                          Tap to switch account
                        </p>
                      </button>
                      <ArrowLeftRight className="h-4 w-4 shrink-0 text-text-muted" />
                      <button
                        type="button"
                        onClick={() => setAccountPendingRemoval(account)}
                        disabled={Boolean(removingAccountId)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-status-error-fg/10 hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label={`Remove ${account.email} from this device`}
                        title="Remove account from this device"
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
            Account Actions
          </h3>
          <div className="divide-y divide-border-default">
            <button
              type="button"
              onClick={() => setPasswordDialogOpen(true)}
              className="flex w-full cursor-pointer items-center justify-between py-3 text-left text-text-primary transition-colors hover:text-action-primary-bg"
            >
              <span className="flex min-w-0 items-center gap-3">
                <Key className="h-4 w-4 shrink-0 text-text-muted" />
                <span className="truncate text-sm font-medium">
                  Change Password
                </span>
              </span>
            </button>
            <button
              type="button"
              onClick={handleAddAccount}
              disabled={
                isSwitchingAccount || isLoggingOut || Boolean(removingAccountId)
              }
              className="flex w-full cursor-pointer items-center justify-between py-3 text-left text-text-primary transition-colors hover:text-action-primary-bg disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="flex min-w-0 items-center gap-3">
                <UserPlus className="h-4 w-4 shrink-0 text-text-muted" />
                <span className="truncate text-sm font-medium">
                  Add Account
                </span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              disabled={isLoggingOut}
              className="flex w-full cursor-pointer items-center justify-between py-3 text-left text-text-primary transition-colors hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="flex min-w-0 items-center gap-3">
                <LogOut className="h-4 w-4 shrink-0 text-text-muted" />
                <span className="truncate text-sm font-medium">
                  {isLoggingOut ? "Logging out..." : "Log out"}
                </span>
              </span>
            </button>
          </div>
        </section>

        <ConfirmDialog
          isOpen={passwordDialogOpen}
          onClose={() => setPasswordDialogOpen(false)}
          title="Change Password"
          message={
            <div className="space-y-3">
              <input
                type="password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                placeholder="Current password"
                className="h-10 w-full rounded-lg border border-border-default bg-surface-card px-3 text-sm text-text-primary outline-none"
              />
              <input
                type="password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                placeholder="New password"
                className="h-10 w-full rounded-lg border border-border-default bg-surface-card px-3 text-sm text-text-primary outline-none"
              />
              {passwordMessage ? (
                <p className="text-xs text-text-muted">{passwordMessage}</p>
              ) : null}
            </div>
          }
          confirmText={isChangingPassword ? "Updating..." : "Update"}
          confirmDisabled={isChangingPassword}
          onConfirm={() => {
            void handleChangePassword();
          }}
        />

        <ConfirmDialog
          isOpen={accountPendingRemoval !== null}
          onClose={() => setAccountPendingRemoval(null)}
          title="Remove account from this device?"
          message={
            <p>
              The saved session for{" "}
              <span className="font-semibold text-text-primary">
                {accountPendingRemoval?.email}
              </span>{" "}
              will be removed. Your LumoraLingo account and synced learning data
              will not be deleted.
            </p>
          }
          confirmText="Remove"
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
                  "Unknown server",
                )}
              </p>
            ) : null}
          </div>
          {activeAccount ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => setAccountPendingRemoval(activeAccount)}
              disabled={isLoggingOut || Boolean(removingAccountId)}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-card hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-50"
              aria-label="Remove active account from this device"
              title="Remove account from this device"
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
          {accountMessage}
        </p>
      ) : null}

      {switchableAccounts.length > 0 ? (
        <div className="mt-2 border-t border-border-default pt-2">
          <p className="px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-text-muted">
            Switch Account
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
                    className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-text-primary transition-colors duration-200 hover:bg-surface-card disabled:cursor-not-allowed disabled:opacity-60"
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
                          "Unknown server",
                        )}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setAccountPendingRemoval(account)}
                    disabled={Boolean(removingAccountId)}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-card hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={`Remove ${account.email} from this device`}
                    title="Remove account from this device"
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

      <button
        type="button"
        role="menuitem"
        onClick={handleAddAccount}
        disabled={
          isSwitchingAccount || isLoggingOut || Boolean(removingAccountId)
        }
        className="inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-text-primary transition-colors duration-200 hover:bg-surface-card disabled:cursor-not-allowed disabled:opacity-60"
      >
        <UserPlus className="h-4 w-4" />
        <span>Add account</span>
      </button>
      <ConfirmDialog
        isOpen={accountPendingRemoval !== null}
        onClose={() => setAccountPendingRemoval(null)}
        title="Remove account from this device?"
        message={
          <p>
            The saved session for{" "}
            <span className="font-semibold text-text-primary">
              {accountPendingRemoval?.email}
            </span>{" "}
            will be removed. Your LumoraLingo account and synced learning data
            will not be deleted.
          </p>
        }
        confirmText="Remove"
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
