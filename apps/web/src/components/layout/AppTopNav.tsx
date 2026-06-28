import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, Maximize2, Minus, User, X } from "lucide-react";
import type { CSSProperties } from "react";

import { useAuth } from "../../context/AuthContext";
import { AccountMenu } from "./AccountMenu";
import { APP_TOP_NAV_TABS, type TopNavTabId } from "./appTopNavConfig";

interface AppTopNavProps {
  activeTab: TopNavTabId;
  onHomeClick?: () => void;
  onTabClick?: (tabId: TopNavTabId, path: string | null) => void;
}

type DragRegionStyle = CSSProperties & {
  WebkitAppRegion?: "drag" | "no-drag";
};

type DesktopWindowControls = {
  minimizeWindow: () => Promise<boolean>;
  toggleMaximizeWindow: () => Promise<boolean>;
  closeWindow: () => Promise<boolean>;
};

const dragRegionStyle: DragRegionStyle = { WebkitAppRegion: "drag" };
const noDragRegionStyle: DragRegionStyle = { WebkitAppRegion: "no-drag" };

function getDesktopWindowControls(): DesktopWindowControls | null {
  if (typeof window === "undefined") {
    return null;
  }

  const desktopApi = window.lumoraDesktop;
  if (
    !desktopApi?.minimizeWindow ||
    !desktopApi.toggleMaximizeWindow ||
    !desktopApi.closeWindow
  ) {
    return null;
  }

  return {
    minimizeWindow: desktopApi.minimizeWindow,
    toggleMaximizeWindow: desktopApi.toggleMaximizeWindow,
    closeWindow: desktopApi.closeWindow,
  };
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
    <div
      className="hidden items-center gap-1 rounded-full border border-border-default bg-surface-raised/90 p-1 shadow-soft lg:flex"
      style={noDragRegionStyle}
    >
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
  const { user } = useAuth() as {
    user?: { username?: string; email?: string } | null;
  };
  const [isDesktopUserMenuOpen, setIsDesktopUserMenuOpen] = useState(false);
  const desktopUserMenuRef = useRef<HTMLDivElement | null>(null);
  const userName = user?.username || user?.email?.split("@")[0] || "Learner";
  const desktopShell = getDesktopWindowControls();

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
    if (!isDesktopUserMenuOpen) {
      return;
    }

    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }

      if (
        desktopUserMenuRef.current &&
        !desktopUserMenuRef.current.contains(target)
      ) {
        setIsDesktopUserMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsDesktopUserMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [isDesktopUserMenuOpen]);

  return (
    <>
      <nav
        data-lumoralingo-app-top-nav="true"
        className="sticky top-0 z-50 hidden border-b border-border-default/80 bg-surface-canvas/90 py-2.5 backdrop-blur-md lg:block"
        style={desktopShell ? dragRegionStyle : undefined}
      >
        <div className="relative flex min-h-10 w-full items-center px-5 lg:px-10">
          <div
            data-lumoralingo-top-nav-brand="true"
            className="absolute left-3 top-1/2 inline-flex -translate-y-1/2 items-center gap-2 lg:left-4"
            style={noDragRegionStyle}
          >
            <button
              type="button"
              onClick={goHome}
              className="inline-flex items-center"
              aria-label="Go home"
            >
              <img
                src="/lumoralingo-icon-bubble.svg"
                alt=""
                aria-hidden="true"
                className="h-9 w-9 rounded-xl shadow-soft transition-transform duration-200 hover:scale-105"
              />
            </button>
          </div>

          <div
            data-lumoralingo-top-nav-tabs="true"
            className="flex w-full justify-center"
          >
            <AppTopNavTabList
              activeTab={activeTab}
              onTabClick={handleTabClick}
              variant="desktop"
            />
          </div>

          <div
            data-lumoralingo-top-nav-account="true"
            className="absolute right-3 top-1/2 hidden -translate-y-1/2 items-center gap-3 lg:right-4 lg:flex"
            style={noDragRegionStyle}
          >
            <div className="relative" ref={desktopUserMenuRef}>
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={isDesktopUserMenuOpen}
                onClick={() => setIsDesktopUserMenuOpen((open) => !open)}
                className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border-default bg-surface-raised px-3 py-1.5 shadow-soft transition-colors duration-200 hover:bg-surface-card"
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
                  className="absolute right-0 top-full z-[80] mt-2 min-w-[240px] rounded-2xl border border-border-default bg-surface-raised p-2 shadow-float"
                >
                  <AccountMenu mode="menu" />
                </div>
              ) : null}
            </div>

            {desktopShell ? (
              <div className="inline-flex items-center gap-1 border-l border-border-default/70 pl-2">
                <button
                  type="button"
                  aria-label="Minimize window"
                  title="Minimize"
                  onClick={() => void desktopShell.minimizeWindow()}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  aria-label="Maximize window"
                  title="Maximize"
                  onClick={() => void desktopShell.toggleMaximizeWindow()}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Close window"
                  title="Close"
                  onClick={() => void desktopShell.closeWindow()}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-raised hover:text-[rgb(var(--color-accent-danger-rgb))]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : null}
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
    </>
  );
}
