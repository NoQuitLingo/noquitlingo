import { useNavigate } from "react-router-dom";
import {
  ArrowLeftRight,
  ChevronDown,
  LogOut,
  Mic,
  Sparkles,
  Trash2,
  User,
  UserPlus,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAuth } from "../../context/AuthContext";
import { APP_TOP_NAV_TABS, type TopNavTabId } from "./appTopNavConfig";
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
import { buildAddAccountLoginPath } from "../../views/auth/loginRouteMode";
import { ConfirmDialog } from "../ui";

interface AppTopNavProps {
  activeTab: TopNavTabId;
  onHomeClick?: () => void;
  onTabClick?: (tabId: TopNavTabId, path: string | null) => void;
}

export function AppTopNavTabList({
  activeTab,
  variant,
  onTabClick,
}: {
  activeTab: TopNavTabId;
  variant: "desktop" | "mobile";
  onTabClick: (tabId: TopNavTabId, path: string | null) => void;
}) {
  if (variant === "mobile") {
    return (
      <div
        className="mx-auto grid w-full max-w-2xl gap-1"
        style={{
          gridTemplateColumns: `repeat(${APP_TOP_NAV_TABS.length}, minmax(0, 1fr))`,
        }}
      >
        {APP_TOP_NAV_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={`mobile-${tab.id}`}
              type="button"
              onClick={() => onTabClick(tab.id, tab.path)}
              className={`flex min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 text-[10px] font-semibold ${
                active
                  ? "bg-action-primary-bg text-text-inverse"
                  : "text-text-muted hover:bg-surface-raised hover:text-text-primary"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="hidden items-center gap-1 rounded-full border border-border-default bg-surface-raised/90 p-1 shadow-sm lg:flex">
      {APP_TOP_NAV_TABS.map((tab) => {
        const Icon = tab.icon;
        const active = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onTabClick(tab.id, tab.path)}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-all ${
              active
                ? "bg-action-primary-bg text-text-inverse"
                : "text-text-muted hover:bg-surface-raised hover:text-text-primary"
            }`}
          >
            <Icon className="h-4 w-4" />
            <span>{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export default function AppTopNav({
  activeTab,
  onHomeClick,
  onTabClick,
}: AppTopNavProps) {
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
  const [isDesktopUserMenuOpen, setIsDesktopUserMenuOpen] = useState(false);
  const [isMobileUserMenuOpen, setIsMobileUserMenuOpen] = useState(false);
  const desktopUserMenuRef = useRef<HTMLDivElement | null>(null);
  const mobileUserMenuRef = useRef<HTMLDivElement | null>(null);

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

  const goHome = () => {
    if (onHomeClick) {
      onHomeClick();
      return;
    }
    navigate("/nav");
  };

  const handleTabClick = (tabId: TopNavTabId, path: string | null) => {
    if (onTabClick) {
      onTabClick(tabId, path);
      return;
    }

    if (!path) {
      goHome();
      return;
    }
    navigate(path);
  };

  const handleLogout = async () => {
    if (isLoggingOut) {
      return;
    }

    setIsLoggingOut(true);
    setIsDesktopUserMenuOpen(false);
    setIsMobileUserMenuOpen(false);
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
      setIsDesktopUserMenuOpen(false);
      setIsMobileUserMenuOpen(false);
      refreshAccounts();
      navigate(0);
    } catch (error) {
      console.error("Account switch failed:", error);
      if (previousActiveAccountId) {
        activateAccountById(previousActiveAccountId);
        refreshAccounts();
      }
    } finally {
      setIsSwitchingAccount(false);
    }
  };

  const handleAddAccount = () => {
    if (isSwitchingAccount || isLoggingOut || removingAccountId) {
      return;
    }
    setIsDesktopUserMenuOpen(false);
    setIsMobileUserMenuOpen(false);
    navigate(buildAddAccountLoginPath());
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
        setIsDesktopUserMenuOpen(false);
        setIsMobileUserMenuOpen(false);
        navigate("/login", { replace: true });
        return;
      }

      const nextUser = await getCurrentUser();
      if (!nextUser) {
        setUser(null);
        setIsDesktopUserMenuOpen(false);
        setIsMobileUserMenuOpen(false);
        navigate("/login", { replace: true });
        return;
      }

      setUser(nextUser);
      setIsDesktopUserMenuOpen(false);
      setIsMobileUserMenuOpen(false);
      navigate(0);
    } catch (error) {
      console.error("Remove account failed:", error);
      refreshAccounts();
    } finally {
      setRemovingAccountId(null);
    }
  };

  useEffect(() => {
    document.documentElement.style.setProperty(
      "--app-mobile-bottom-nav-height",
      "3.9rem",
    );

    return () => {
      document.documentElement.style.removeProperty(
        "--app-mobile-bottom-nav-height",
      );
    };
  }, []);

  useEffect(() => {
    if (!isDesktopUserMenuOpen && !isMobileUserMenuOpen) {
      return;
    }
    refreshAccounts();
  }, [isDesktopUserMenuOpen, isMobileUserMenuOpen]);

  const activeAccount =
    accounts.find((item) => item.id === activeAccountId) || null;
  const switchableAccounts = accounts.filter(
    (item) => item.id !== activeAccountId,
  );

  const renderAccountManager = () => {
    if (accounts.length === 0) {
      return null;
    }

    return (
      <div className="mt-2 border-t border-border-default pt-2">
        {activeAccount ? (
          <div className="rounded-xl px-3 py-2">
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
                  onClick={() => {
                    setAccountPendingRemoval(activeAccount);
                  }}
                  disabled={Boolean(removingAccountId)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-card hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-50"
                  aria-label="Delete active account"
                  title="Delete account"
                >
                  {removingAccountId === activeAccount.id ? (
                    <span className="h-3 w-3 rounded-full border border-border-default border-t-action-primary-bg animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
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
                  onClick={() => {
                    void handleSwitchAccount(account);
                  }}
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
                  onClick={() => {
                    setAccountPendingRemoval(account);
                  }}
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
    );
  };

  useEffect(() => {
    if (!isDesktopUserMenuOpen && !isMobileUserMenuOpen) {
      return;
    }

    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }

      if (
        isDesktopUserMenuOpen &&
        desktopUserMenuRef.current &&
        !desktopUserMenuRef.current.contains(target)
      ) {
        setIsDesktopUserMenuOpen(false);
      }

      if (
        isMobileUserMenuOpen &&
        mobileUserMenuRef.current &&
        !mobileUserMenuRef.current.contains(target)
      ) {
        setIsMobileUserMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsDesktopUserMenuOpen(false);
        setIsMobileUserMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [isDesktopUserMenuOpen, isMobileUserMenuOpen]);

  return (
    <>
      <nav className="sticky top-0 z-50 border-b border-border-default/80 bg-surface-canvas/90 px-3 py-2.5 backdrop-blur-md sm:px-5 sm:py-4 lg:px-10">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-2 sm:gap-4">
          <div className="inline-flex items-center gap-2">
            <button
              type="button"
              onClick={goHome}
              className="inline-flex items-center gap-2"
              aria-label="Go home"
            >
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-action-primary-bg text-text-inverse shadow-sm sm:h-9 sm:w-9">
                <Sparkles className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              </div>
              <span className="hidden text-lg font-bold tracking-tight text-text-primary sm:inline">
                LumoraLingo
              </span>
            </button>
          </div>

          <div className="flex items-center lg:hidden">
            <div className="relative" ref={mobileUserMenuRef}>
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={isMobileUserMenuOpen}
                onClick={() => setIsMobileUserMenuOpen((open) => !open)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border-default bg-surface-raised px-2.5 py-1 shadow-sm transition-colors duration-200 hover:bg-surface-card"
              >
                <div className="flex h-7 w-7 items-center justify-center rounded-full bg-action-primary-bg text-text-inverse">
                  <User className="h-3.5 w-3.5" />
                </div>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-text-muted transition-transform duration-200 ${
                    isMobileUserMenuOpen ? "rotate-180" : "rotate-0"
                  }`}
                />
              </button>

              {isMobileUserMenuOpen ? (
                <div
                  role="menu"
                  className="absolute right-0 top-full z-[80] mt-2 min-w-[220px] rounded-2xl border border-border-default bg-surface-raised p-2 shadow-2xl"
                >
                  <div className="rounded-xl px-3 py-2">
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
                  {renderAccountManager()}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleAddAccount}
                    disabled={
                      isSwitchingAccount ||
                      isLoggingOut ||
                      Boolean(removingAccountId)
                    }
                    className="mt-1 inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-text-primary transition-colors duration-200 hover:bg-surface-card disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <UserPlus className="h-4 w-4" />
                    <span>Add account</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleLogout()}
                    disabled={isLoggingOut}
                    className="mt-1 inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-text-primary transition-colors duration-200 hover:bg-surface-card disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <LogOut className="h-4 w-4" />
                    <span>{isLoggingOut ? "Logging out..." : "Log out"}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>

          <AppTopNavTabList
            activeTab={activeTab}
            onTabClick={handleTabClick}
            variant="desktop"
          />

          <div className="hidden items-center gap-3 lg:flex">
            <button
              type="button"
              onClick={() => navigate("/voice-lab")}
              className="inline-flex items-center gap-2 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse transition hover:bg-action-primary-bg/90 active:scale-95"
            >
              <Mic className="h-4 w-4" />
              <span>Voice Lab</span>
            </button>

            <div className="relative" ref={desktopUserMenuRef}>
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={isDesktopUserMenuOpen}
                onClick={() => setIsDesktopUserMenuOpen((open) => !open)}
                className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border-default bg-surface-raised px-3 py-1.5 shadow-sm transition-colors duration-200 hover:bg-surface-card"
              >
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-action-primary-bg text-text-inverse">
                  <User className="h-4 w-4" />
                </div>
                <span className="max-w-32 truncate text-sm font-semibold text-text-primary">
                  {userName}
                </span>
                <ChevronDown
                  className={`h-4 w-4 text-text-muted transition-transform duration-200 ${
                    isDesktopUserMenuOpen ? "rotate-180" : "rotate-0"
                  }`}
                />
              </button>

              {isDesktopUserMenuOpen ? (
                <div
                  role="menu"
                  className="absolute right-0 top-full z-[80] mt-2 min-w-[220px] rounded-2xl border border-border-default bg-surface-raised p-2 shadow-2xl"
                >
                  <div className="rounded-xl px-3 py-2">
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
                  {renderAccountManager()}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleAddAccount}
                    disabled={
                      isSwitchingAccount ||
                      isLoggingOut ||
                      Boolean(removingAccountId)
                    }
                    className="mt-1 inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-text-primary transition-colors duration-200 hover:bg-surface-card disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <UserPlus className="h-4 w-4" />
                    <span>Add account</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleLogout()}
                    disabled={isLoggingOut}
                    className="mt-1 inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-text-primary transition-colors duration-200 hover:bg-surface-card disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <LogOut className="h-4 w-4" />
                    <span>{isLoggingOut ? "Logging out..." : "Log out"}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </nav>

      <nav className="fixed inset-x-0 bottom-0 z-[70] border-t border-border-default/80 bg-surface-canvas/95 px-2 pb-[max(0.4rem,env(safe-area-inset-bottom))] pt-1.5 backdrop-blur-md lg:hidden">
        <AppTopNavTabList
          activeTab={activeTab}
          onTabClick={handleTabClick}
          variant="mobile"
        />
      </nav>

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
    </>
  );
}
