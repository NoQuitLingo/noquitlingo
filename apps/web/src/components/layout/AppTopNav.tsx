import { useNavigate } from "react-router-dom";
import {
  BarChart2,
  BookOpen,
  ChevronDown,
  Compass,
  Home,
  LogOut,
  Mic,
  Settings,
  Sparkles,
  User,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAuth } from "../../context/AuthContext";

export type TopNavTabId =
  | "home"
  | "library"
  | "discover"
  | "stats"
  | "settings";

interface TopNavTab {
  id: TopNavTabId;
  label: string;
  icon: LucideIcon;
  path: string | null;
}

export const APP_TOP_NAV_TABS: TopNavTab[] = [
  { id: "home", label: "Home", icon: Home, path: null },
  {
    id: "library",
    label: "Library",
    icon: BookOpen,
    path: "/sources?tab=library",
  },
  {
    id: "discover",
    label: "Discover",
    icon: Compass,
    path: "/sources?tab=discover",
  },
  { id: "stats", label: "Stats", icon: BarChart2, path: "/performance" },
  { id: "settings", label: "Settings", icon: Settings, path: "/settings" },
];

interface AppTopNavProps {
  activeTab: TopNavTabId;
  onHomeClick?: () => void;
  onTabClick?: (tabId: TopNavTabId, path: string | null) => void;
}

export default function AppTopNav({
  activeTab,
  onHomeClick,
  onTabClick,
}: AppTopNavProps) {
  const navigate = useNavigate();
  const { user, logout } = useAuth() as {
    user?: { username?: string; email?: string } | null;
    logout: () => Promise<void>;
  };
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isDesktopUserMenuOpen, setIsDesktopUserMenuOpen] = useState(false);
  const [isMobileUserMenuOpen, setIsMobileUserMenuOpen] = useState(false);
  const desktopUserMenuRef = useRef<HTMLDivElement | null>(null);
  const mobileUserMenuRef = useRef<HTMLDivElement | null>(null);

  const userName = user?.username || user?.email?.split("@")[0] || "Learner";
  const userEmail = user?.email || "";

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
      <nav className="sticky top-0 z-50 border-b border-border-default/80 bg-bg-base/90 px-5 py-4 backdrop-blur-md lg:px-10">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4">
          <div className="inline-flex items-center gap-2">
            <button
              type="button"
              onClick={goHome}
              className="inline-flex items-center gap-2"
              aria-label="Go home"
            >
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent-primary text-text-inverse shadow-sm">
                <Sparkles className="h-4 w-4" />
              </div>
              <span className="hidden text-lg font-bold tracking-tight text-text-primary sm:inline">
                English101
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
                className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-3 py-1.5 shadow-sm transition-colors duration-200 hover:bg-bg-surface"
              >
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-primary text-text-inverse">
                  <User className="h-4 w-4" />
                </div>
                <ChevronDown
                  className={`h-4 w-4 text-text-muted transition-transform duration-200 ${
                    isMobileUserMenuOpen ? "rotate-180" : "rotate-0"
                  }`}
                />
              </button>

              {isMobileUserMenuOpen ? (
                <div
                  role="menu"
                  className="absolute right-0 top-full z-[80] mt-2 min-w-[220px] rounded-2xl border border-border-default bg-bg-elevated p-2 shadow-2xl"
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
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleLogout()}
                    disabled={isLoggingOut}
                    className="mt-1 inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-text-primary transition-colors duration-200 hover:bg-bg-surface disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <LogOut className="h-4 w-4" />
                    <span>{isLoggingOut ? "Logging out..." : "Log out"}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>

          <div className="hidden items-center gap-1 rounded-full border border-border-default bg-bg-elevated/90 p-1 shadow-sm lg:flex">
            {APP_TOP_NAV_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleTabClick(tab.id, tab.path)}
                  className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-all ${
                    active
                      ? "bg-accent-primary text-text-inverse"
                      : "text-text-muted hover:bg-bg-elevated hover:text-text-primary"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="hidden items-center gap-3 lg:flex">
            <button
              type="button"
              onClick={() => navigate("/voice-lab")}
              className="inline-flex items-center gap-2 rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse transition hover:bg-accent-primary/90 active:scale-95"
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
                className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-3 py-1.5 shadow-sm transition-colors duration-200 hover:bg-bg-surface"
              >
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-primary text-text-inverse">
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
                  className="absolute right-0 top-full z-[80] mt-2 min-w-[220px] rounded-2xl border border-border-default bg-bg-elevated p-2 shadow-2xl"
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
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleLogout()}
                    disabled={isLoggingOut}
                    className="mt-1 inline-flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-text-primary transition-colors duration-200 hover:bg-bg-surface disabled:cursor-not-allowed disabled:opacity-60"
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

      <nav className="fixed inset-x-0 bottom-0 z-[70] border-t border-border-default/80 bg-bg-base/95 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 backdrop-blur-md lg:hidden">
        <div className="mx-auto grid w-full max-w-2xl grid-cols-5 gap-1">
          {APP_TOP_NAV_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={`mobile-${tab.id}`}
                type="button"
                onClick={() => handleTabClick(tab.id, tab.path)}
                className={`flex min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-[10px] font-semibold ${
                  active
                    ? "bg-accent-primary text-text-inverse"
                    : "text-text-muted hover:bg-bg-elevated hover:text-text-primary"
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
}
