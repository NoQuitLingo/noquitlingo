import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeftRight,
  Check,
  LogOut,
  Trash2,
  User,
  UserPlus,
} from "lucide-react";

import {
  activateAccountById,
  getCurrentUser,
  initializeAuthBaseUrlFromStorage,
} from "../../api/auth";
import {
  readAccountRegistry,
  removeAccountProfile,
  type AccountProfile,
} from "../../auth/accountProfiles";
import { useAuth } from "../../context/AuthContext";
import { buildAddAccountLoginPath } from "../../views/auth/loginRouteMode";
import { ConfirmDialog } from "../ui";

type AccountMenuMode = "menu" | "settings";

export function AccountMenu({ mode = "menu" }: { mode?: AccountMenuMode }) {
  const navigate = useNavigate();
  const { user, logout, setUser } = useAuth() as {
    user?: { username?: string; email?: string } | null;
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
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<AccountProfile[]>([]);

  const userName = user?.username || user?.email?.split("@")[0] || "Learner";
  const userEmail = user?.email || "";

  const refreshAccounts = () => {
    const registry = readAccountRegistry();
    setAccounts(registry.accounts);
    setActiveAccountId(registry.activeAccountId);
  };

  const getBackendTag = (backendBaseUrl: string): "Local" | "Remote" => {
    if (
      backendBaseUrl.includes("127.0.0.1") ||
      backendBaseUrl.includes("localhost")
    ) {
      return "Local";
    }
    return "Remote";
  };

  useEffect(() => {
    refreshAccounts();
  }, []);

  const activeAccount =
    accounts.find((item) => item.id === activeAccountId) || null;
  const switchableAccounts = accounts.filter(
    (item) => item.id !== activeAccountId,
  );
  const profileInitial = (
    activeAccount?.email || userName || userEmail || "L"
  )[0].toUpperCase();

  const handleAddAccount = () => {
    navigate(buildAddAccountLoginPath());
  };

  const handleLogout = async () => {
    if (isLoggingOut) {
      return;
    }

    setIsLoggingOut(true);
    try {
      await logout();
    } catch (error) {
      console.error("Logout failed:", error);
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
      console.error("Switch account failed:", error);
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

    try {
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
      console.error("Remove account failed:", error);
      refreshAccounts();
    } finally {
      setRemovingAccountId(null);
    }
  };

  const itemClass =
    mode === "settings"
      ? "rounded-xl border border-border-default bg-surface-raised/70 px-3 py-3"
      : "rounded-xl px-3 py-2";

  if (mode === "settings") {
    return (
      <div className="divide-y divide-border-default">
        <div className="flex items-center gap-3 pb-4">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-action-primary-bg text-sm font-bold text-text-inverse">
              {profileInitial}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-text-primary">
                {userName}
              </p>
              <p className="mt-0.5 truncate text-xs text-text-muted">
                {activeAccount?.email || userEmail || "No active session"}
              </p>
              {activeAccountId ? (
                <p className="mt-1 text-[10px] font-mono uppercase tracking-wider text-action-primary-bg">
                  Active account
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={handleAddAccount}
              disabled={
                isSwitchingAccount || isLoggingOut || Boolean(removingAccountId)
              }
              className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-border-default bg-surface-card text-text-primary transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-60"
              aria-label="Add account"
              title="Add account"
            >
              <UserPlus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              disabled={isLoggingOut}
              className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-status-error-fg/30 text-status-error-fg transition-colors hover:bg-status-error-fg/10 disabled:cursor-not-allowed disabled:opacity-60"
              aria-label="Log out"
              title="Log out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="pt-4">
          <p className="text-[10px] font-mono uppercase tracking-wider text-text-muted">
            Saved accounts
          </p>
          {accounts.length > 0 ? (
            <div className="mt-2 overflow-hidden rounded-xl border border-border-default bg-surface-raised/70">
              <div className="divide-y divide-border-default">
              {accounts.map((account) => {
                const isActive = account.id === activeAccountId;
                const isRemovingThis = removingAccountId === account.id;
                return (
                  <div
                    key={account.id}
                    className="flex items-center gap-3 px-3 py-3"
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border-default bg-surface-card text-xs font-bold text-text-secondary">
                      {account.email[0]?.toUpperCase() || "U"}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-text-primary">
                        {account.email}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] font-mono uppercase tracking-wide text-text-muted">
                        {getBackendTag(account.backendBaseUrl)} -{" "}
                        {account.backendBaseUrl}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {isActive ? (
                        <span
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-action-primary-bg/30 bg-action-primary-bg/10 text-action-primary-bg"
                          aria-label="Active account"
                          title="Active account"
                        >
                          <Check className="h-4 w-4" />
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleSwitchAccount(account)}
                          disabled={
                            isSwitchingAccount || Boolean(removingAccountId)
                          }
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border-default bg-surface-card text-text-primary transition-colors hover:bg-surface-canvas disabled:cursor-not-allowed disabled:opacity-60"
                          aria-label={`Switch to ${account.email}`}
                          title="Switch account"
                        >
                          <ArrowLeftRight className="h-3.5 w-3.5 text-text-muted" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setAccountPendingRemoval(account)}
                        disabled={Boolean(removingAccountId)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-status-error-fg/10 hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label={`Delete ${account.email}`}
                        title="Delete account"
                      >
                        {isRemovingThis ? (
                          <span className="h-3.5 w-3.5 rounded-full border border-border-default border-t-action-primary-bg animate-spin" />
                        ) : (
                          <Trash2 className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
              </div>
            </div>
          ) : (
            <p className="mt-2 rounded-xl border border-border-default bg-surface-raised/70 px-3 py-3 text-sm text-text-muted">
              No saved accounts on this device.
            </p>
          )}
        </div>

        <ConfirmDialog
          isOpen={accountPendingRemoval !== null}
          onClose={() => setAccountPendingRemoval(null)}
          title="Delete saved account?"
          message={
            <p>
              Delete account{" "}
              <span className="font-semibold text-text-primary">
                {accountPendingRemoval?.email}
              </span>
              ? This removes its saved session on this device.
            </p>
          }
          confirmText="Delete"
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
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-action-primary-bg text-text-inverse">
            <User className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-text-primary">
              {userName}
            </p>
            {userEmail ? (
              <p className="mt-0.5 truncate text-xs text-text-muted">
                {userEmail}
              </p>
            ) : null}
            {activeAccountId ? (
              <p className="mt-1 text-[10px] font-mono uppercase tracking-wider text-action-primary-bg">
                Active account
              </p>
            ) : null}
          </div>
        </div>
      </div>

      {accounts.length > 0 ? (
        <div className="mt-2 border-t border-border-default pt-2">
          {activeAccount ? (
            <div className={itemClass}>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-semibold text-text-primary">
                  {activeAccount.email}
                </span>
                <div className="flex items-center gap-1">
                  <span className="rounded-full border border-action-primary-bg/30 bg-action-primary-bg/10 px-2 py-0.5 text-[10px] font-mono uppercase tracking-wide text-action-primary-bg">
                    Active
                  </span>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setAccountPendingRemoval(activeAccount)}
                    disabled={Boolean(removingAccountId)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-card hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label="Delete active account"
                    title="Delete account"
                  >
                    {removingAccountId === activeAccount.id ? (
                      <span className="h-3.5 w-3.5 rounded-full border border-border-default border-t-action-primary-bg animate-spin" />
                    ) : (
                      <Trash2 className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
              <span className="mt-1 block truncate text-[10px] font-mono uppercase tracking-wide text-text-muted">
                {getBackendTag(activeAccount.backendBaseUrl)} -{" "}
                {activeAccount.backendBaseUrl}
              </span>
            </div>
          ) : null}

          {switchableAccounts.length > 0 ? (
            <p className="px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-text-muted">
              Switch Account
            </p>
          ) : null}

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
                        {getBackendTag(account.backendBaseUrl)} -{" "}
                        {account.backendBaseUrl}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setAccountPendingRemoval(account)}
                    disabled={Boolean(removingAccountId)}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-card hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={`Delete ${account.email}`}
                    title="Delete account"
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
        disabled={isSwitchingAccount || isLoggingOut || Boolean(removingAccountId)}
        className="inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-text-primary transition-colors duration-200 hover:bg-surface-card disabled:cursor-not-allowed disabled:opacity-60"
      >
        <UserPlus className="h-4 w-4" />
        <span>Add account</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => void handleLogout()}
        disabled={isLoggingOut}
        className="inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-text-primary transition-colors duration-200 hover:bg-surface-card disabled:cursor-not-allowed disabled:opacity-60"
      >
        <LogOut className="h-4 w-4" />
        <span>{isLoggingOut ? "Logging out..." : "Log out"}</span>
      </button>

      <ConfirmDialog
        isOpen={accountPendingRemoval !== null}
        onClose={() => setAccountPendingRemoval(null)}
        title="Delete saved account?"
        message={
          <p>
            Delete account{" "}
            <span className="font-semibold text-text-primary">
              {accountPendingRemoval?.email}
            </span>
            ? This removes its saved session on this device.
          </p>
        }
        confirmText="Delete"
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
