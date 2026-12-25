import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ChevronDown, User } from "lucide-react";
import { useI18n } from "@noquitlingo/i18n/react";

import { useAuth } from "../../context/AuthContext";
import { AccountMenu } from "./AccountMenu";
import { useProtectedAvatarUrl } from "../../hooks/useProtectedAvatarUrl";
import { APP_TOP_NAV_TABS, type TopNavTabId } from "./appTopNavConfig";
import { AnimatedNavIcon } from "./AnimatedNavIcon";
import {
  getServerTopNavMotionSelection,
  getTopNavMotionSelection,
  requestTopNavMotion,
  subscribeTopNavMotion,
  type TopNavMotionSelection,
} from "./appTopNavMotion";
import { AppTitlebarBrand, DesktopWindowControls } from "./AppTitlebarChrome";
import {
  desktopDragRegionStyle,
  desktopNoDragRegionStyle,
  getDesktopWindowControls,
  isMacDesktopShell,
} from "./desktopTitlebar";

interface AppTopNavProps {
  activeTab: TopNavTabId;
  onHomeClick?: () => void;
  onTabClick?: (tabId: TopNavTabId, path: string | null) => void;
}

export function AppTopNavTabList({
  activeTab,
  variant,
  onTabClick,
  motionSelection,
}: {
  activeTab: TopNavTabId;
  variant: "desktop" | "mobile";
  onTabClick: (tabId: TopNavTabId, path: string | null) => void;
  motionSelection?: TopNavMotionSelection | null;
}) {
  const { t } = useI18n();

  if (variant === "mobile") {
    return (
      <div
        className="mx-auto grid w-full max-w-2xl gap-1"
        style={{
          gridTemplateColumns: `repeat(${APP_TOP_NAV_TABS.length}, minmax(0, 1fr))`,
        }}
      >
        {APP_TOP_NAV_TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={`mobile-${tab.id}`}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => onTabClick(tab.id, tab.path)}
              className={`flex min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 text-[10px] font-semibold ${
                active
                  ? "bg-action-primary-bg text-text-inverse"
                  : "text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
              }`}
            >
              <AnimatedNavIcon
                icon={tab.id}
                active={active}
                selection={motionSelection}
                className="h-3.5 w-3.5"
              />
              <span className="truncate">{t(tab.messageId)}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className="hidden items-center gap-1 lg:flex"
      style={desktopNoDragRegionStyle}
    >
      {APP_TOP_NAV_TABS.map((tab) => {
        const active = activeTab === tab.id;
        // Route-owned headers remount under the pointer; do not replay a background fade.
        return (
          <button
            key={tab.id}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => onTabClick(tab.id, tab.path)}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition-[color] hover:bg-action-ghost-bgHover active:bg-action-ghost-bgHover focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 ${
              active
                ? "text-action-primary-bg"
                : "text-text-muted hover:text-text-primary"
            }`}
          >
            <AnimatedNavIcon
              icon={tab.id}
              active={active}
              selection={motionSelection}
              className="h-4 w-4"
            />
            <span>{t(tab.messageId)}</span>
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
  const location = useLocation();
  const selection = useSyncExternalStore(
    subscribeTopNavMotion,
    getTopNavMotionSelection,
    getServerTopNavMotionSelection,
  );
  const motionSelection =
    selection?.tab === activeTab && selection.fromLocationKey !== location.key
      ? selection
      : null;
  const { t } = useI18n();
  const { user } = useAuth() as {
    user?: {
      username?: string;
      email?: string;
      avatar_url?: string | null;
    } | null;
  };
  const [isDesktopUserMenuOpen, setIsDesktopUserMenuOpen] = useState(false);
  const desktopUserMenuRef = useRef<HTMLDivElement | null>(null);
  const userName =
    user?.username ||
    user?.email?.split("@")[0] ||
    t("navigation:account.learnerFallback");
  const avatarUrl = useProtectedAvatarUrl(user?.avatar_url);
  const desktopShell = getDesktopWindowControls();
  const isMacDesktop = isMacDesktopShell();

  const goHome = () => {
    if (onHomeClick) {
      onHomeClick();
      return;
    }
    navigate("/nav");
  };

  const handleTabClick = (tabId: TopNavTabId, path: string | null) => {
    if (tabId !== activeTab) requestTopNavMotion(tabId, location.key);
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

      const targetElement =
        target instanceof Element ? target : target.parentElement;
      if (targetElement?.closest('[data-noquitlingo-dialog-root="true"]')) {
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
        data-noquitlingo-app-top-nav="true"
        className="sticky top-0 z-50 hidden border-b border-surface-desktopCanvas bg-surface-desktopCanvas py-2.5 lg:block"
        style={desktopShell ? desktopDragRegionStyle : undefined}
      >
        <div className="relative flex min-h-10 w-full items-center px-5 lg:px-10">
          <div
            data-noquitlingo-top-nav-brand="true"
            className={`absolute top-1/2 inline-flex -translate-y-1/2 items-center gap-2 ${
              isMacDesktop ? "right-3 lg:right-4" : "left-3 lg:left-4"
            }`}
            style={desktopNoDragRegionStyle}
          >
            <AppTitlebarBrand
              ariaLabel={t("navigation:actions.goHome")}
              onClick={goHome}
            />
          </div>

          <div
            data-noquitlingo-top-nav-tabs="true"
            className="flex w-full justify-center"
          >
            <AppTopNavTabList
              activeTab={activeTab}
              onTabClick={handleTabClick}
              variant="desktop"
              motionSelection={motionSelection}
            />
          </div>

          <div
            data-noquitlingo-top-nav-account="true"
            className={`absolute top-1/2 hidden -translate-y-1/2 items-center gap-3 lg:flex ${
              isMacDesktop ? "right-16 lg:right-20" : "right-3 lg:right-4"
            }`}
            style={desktopNoDragRegionStyle}
          >
            <div
              className="group/account-control relative"
              ref={desktopUserMenuRef}
            >
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={isDesktopUserMenuOpen}
                aria-label={t("navigation:actions.openAccountMenuFor", {
                  name: userName,
                })}
                onClick={() => setIsDesktopUserMenuOpen((open) => !open)}
                className="inline-flex cursor-pointer items-center overflow-hidden rounded-full border border-transparent bg-transparent p-1.5 transition-[background-color,border-color,padding] duration-200 group-hover/account-control:border-border-default group-hover/account-control:bg-surface-raised group-hover/account-control:px-3 group-focus-within/account-control:border-border-default group-focus-within/account-control:bg-surface-raised group-focus-within/account-control:px-3"
              >
                <div
                  data-noquitlingo-account-avatar="true"
                  className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-action-primary-bg text-text-inverse ring-1 ring-border-default"
                >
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
                <span
                  data-noquitlingo-account-details="true"
                  className="ms-0 inline-flex min-w-0 max-w-0 translate-x-1 items-center gap-2 overflow-hidden opacity-0 transition-[max-width,margin,opacity,transform] duration-200 ease-out rtl:-translate-x-1 group-hover/account-control:ms-2 group-hover/account-control:max-w-[9.5rem] group-hover/account-control:translate-x-0 group-hover/account-control:opacity-100 group-focus-within/account-control:ms-2 group-focus-within/account-control:max-w-[9.5rem] group-focus-within/account-control:translate-x-0 group-focus-within/account-control:opacity-100 motion-reduce:transition-none"
                >
                  <span className="max-w-32 truncate whitespace-nowrap text-sm font-semibold text-text-primary">
                    {userName}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-text-muted transition-transform duration-200 ${
                      isDesktopUserMenuOpen ? "rotate-180" : "rotate-0"
                    }`}
                  />
                </span>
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

            <DesktopWindowControls />
          </div>
        </div>
      </nav>

      <nav className="fixed inset-x-0 bottom-0 z-[70] border-t border-border-default/80 bg-surface-canvas/95 px-2 pb-[max(0.4rem,env(safe-area-inset-bottom))] pt-1.5 backdrop-blur-md lg:hidden">
        <AppTopNavTabList
          activeTab={activeTab}
          onTabClick={handleTabClick}
          variant="mobile"
          motionSelection={motionSelection}
        />
      </nav>
    </>
  );
}
