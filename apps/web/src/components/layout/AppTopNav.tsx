import { useNavigate } from "react-router-dom";
import {
  BarChart2,
  BookOpen,
  Compass,
  Home,
  Mic,
  Settings,
  Sparkles,
  User,
  type LucideIcon,
} from "lucide-react";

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

const UserPill = () => {
  const { user } = useAuth() as {
    user?: { username?: string; email?: string } | null;
  };

  const name = user?.username || user?.email?.split("@")[0] || "Learner";

  return (
    <div className="inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-3 py-1.5 shadow-sm">
      <div className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-primary text-text-inverse">
        <User className="h-4 w-4" />
      </div>
      <span className="max-w-32 truncate text-sm font-semibold text-text-primary">
        {name}
      </span>
    </div>
  );
};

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
            <UserPill />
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
