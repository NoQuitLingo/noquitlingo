import {
  BarChart2,
  BookOpen,
  Compass,
  ChevronDown,
  Home,
  LogOut,
  Mic,
  Settings,
  Sparkles,
  User,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

const tabs = [
  { id: "home", label: "Home", icon: Home, path: "/nav" },
  { id: "library", label: "Library", icon: BookOpen, path: "/library" },
  { id: "discover", label: "Discover", icon: Compass, path: "/discover" },
  { id: "stats", label: "Stats", icon: BarChart2, path: "/performance" },
  { id: "settings", label: "Settings", icon: Settings, path: "/settings" },
] as const;

export type MainRouteTabId = (typeof tabs)[number]["id"];

interface MainRouteHeaderProps {
  activeTabOverride?: MainRouteTabId;
  onHomeClick?: () => void;
  onTabClick?: (tabId: MainRouteTabId, path: string) => void;
}

const resolveActiveTab = (pathname: string) => {
  if (pathname.startsWith("/settings")) return "settings";
  if (pathname.startsWith("/performance")) return "stats";
  if (pathname.startsWith("/discover")) return "discover";
  if (
    pathname.startsWith("/library") ||
    pathname.startsWith("/reading") ||
    pathname.startsWith("/sentence-study")
  ) {
    return "library";
  }
  return "home";
};

export default function MainRouteHeader({
  activeTabOverride,
  onHomeClick,
  onTabClick,
}: MainRouteHeaderProps = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const activeTab = activeTabOverride ?? resolveActiveTab(location.pathname);
  const { user, logout } = useAuth() as {
    user?: { username?: string; email?: string } | null;
    logout: () => Promise<void>;
  };
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement | null>(null);
  const name = user?.username || user?.email?.split("@")[0] || "Learner";

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (!userMenuRef.current) return;
      if (!userMenuRef.current.contains(event.target as Node)) {
        setIsUserMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, []);

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      await logout();
    } finally {
      setIsUserMenuOpen(false);
      setIsLoggingOut(false);
    }
  };

  return (
    <>
      <nav className="sticky top-0 z-50 border-b border-border/90 bg-bg-surface/88 px-5 py-4 backdrop-blur-xl lg:px-10">
        <div className="relative mx-auto flex w-full max-w-6xl items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => {
              if (onHomeClick) {
                onHomeClick();
                return;
              }
              navigate("/nav");
            }}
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

          <div className="absolute left-1/2 hidden -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-bg-surface/95 p-1 shadow-sm backdrop-blur-xl lg:flex">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    if (onTabClick) {
                      onTabClick(tab.id, tab.path);
                      return;
                    }
                    navigate(tab.path);
                  }}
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
          </div>

          <div ref={userMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setIsUserMenuOpen((prev) => !prev)}
              className="hidden items-center gap-2 rounded-full border border-border-subtle bg-bg-surface px-3 py-1.5 shadow-sm transition hover:bg-bg-elevated lg:inline-flex"
              aria-haspopup="menu"
              aria-expanded={isUserMenuOpen}
              aria-label="Open user menu"
            >
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-primary text-text-inverse">
                <User className="h-4 w-4" />
              </div>
              <span className="max-w-32 truncate text-sm font-semibold text-text-primary">
                {name}
              </span>
              <ChevronDown className="h-4 w-4 text-text-muted" />
            </button>

            <button
              type="button"
              onClick={() => setIsUserMenuOpen((prev) => !prev)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border-subtle bg-bg-surface text-text-secondary transition hover:bg-bg-elevated lg:hidden"
              aria-haspopup="menu"
              aria-expanded={isUserMenuOpen}
              aria-label="Open user menu"
            >
              <User className="h-4 w-4" />
            </button>

            {isUserMenuOpen ? (
              <div
                role="menu"
                className="absolute right-0 top-full z-50 mt-2 w-44 rounded-xl border border-border-subtle bg-bg-surface p-1.5 shadow-lg"
              >
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  disabled={isLoggingOut}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-semibold text-text-secondary transition hover:bg-bg-elevated disabled:opacity-60"
                >
                  <LogOut className="h-4 w-4" />
                  <span>{isLoggingOut ? "Signing out..." : "Sign out"}</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </nav>

      <nav className="fixed bottom-0 left-0 right-0 z-40 border-t border-border-subtle bg-bg-surface/95 px-5 pb-[calc(env(safe-area-inset-bottom,0px)+10px)] pt-2.5 backdrop-blur-xl lg:hidden">
        <div className="flex items-center justify-between">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  if (onTabClick) {
                    onTabClick(tab.id, tab.path);
                    return;
                  }
                  navigate(tab.path);
                }}
                className={`flex min-w-[56px] flex-col items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition-colors ${
                  active
                    ? "bg-accent-primary/10 text-accent-primary"
                    : "text-text-muted"
                }`}
              >
                <Icon className="h-5 w-5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
}
