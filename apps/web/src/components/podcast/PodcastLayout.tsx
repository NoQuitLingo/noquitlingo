/**
 * Podcast Layout - Shared wrapper for podcast views with header and consistent styling.
 * Includes navigation tabs: Library, Search, Downloads
 */

import type { ReactNode } from "react";
import { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import {
  ArrowLeft,
  ChevronRight,
  Headphones,
  Search,
  Library,
  CloudOff,
  HardDrive,
  Heart,
  ListMusic,
} from "lucide-react";
import AppTopNav from "../layout/AppTopNav";
import { usePodcast } from "../../context/PodcastContext";
import { getStorageEstimate } from "../../utils/offline";
import { navigateBackOr } from "../../utils/navigation";

interface PodcastLayoutProps {
  children: ReactNode;
  title?: string;
  showBackButton?: boolean;
  showHeaderDetails?: boolean;
  scrollMode?: "page" | "contained";
}

interface StorageInfo {
  usedMB: string;
  quotaMB: string;
}

const PODCAST_TAB_SCROLL_KEY = "podcast:tabs:scrollLeft";

export default function PodcastLayout({
  children,
  title,
  showBackButton = true,
  showHeaderDetails = false,
  scrollMode = "page",
}: PodcastLayoutProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { offlineEpisodes } = usePodcast();

  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const libraryTabRef = useRef<HTMLButtonElement | null>(null);
  const searchTabRef = useRef<HTMLButtonElement | null>(null);
  const downloadsTabRef = useRef<HTMLButtonElement | null>(null);
  const favoritesTabRef = useRef<HTMLButtonElement | null>(null);
  const playlistsTabRef = useRef<HTMLButtonElement | null>(null);
  const hasInitializedTabPositionRef = useRef(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const isLibrary = location.pathname === "/podcast";
  const isSearch = location.pathname === "/podcast/search";
  const isDownloads = location.pathname === "/podcast/downloads";
  const isFavorites = location.pathname === "/podcast/favorites";
  const isPlaylists =
    location.pathname === "/podcast/playlists" ||
    location.pathname.startsWith("/podcast/playlist/");
  const isFromNavPodcastSource = useMemo(() => {
    const params = new URLSearchParams(location.search);
    return (
      params.get("from") === "nav" && params.get("collection") === "podcast"
    );
  }, [location.search]);
  const navOriginQuery = isFromNavPodcastSource
    ? "?from=nav&collection=podcast"
    : "";
  const isContainedScroll = scrollMode === "contained";

  const activeTabRef = isLibrary
    ? libraryTabRef
    : isSearch
      ? searchTabRef
      : isDownloads
        ? downloadsTabRef
        : isFavorites
          ? favoritesTabRef
          : playlistsTabRef;

  // Load storage info on mount
  useEffect(() => {
    getStorageEstimate().then(setStorageInfo);
  }, []);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;

    const savedScrollLeft = window.sessionStorage.getItem(
      PODCAST_TAB_SCROLL_KEY,
    );
    if (savedScrollLeft) {
      const parsedScrollLeft = Number(savedScrollLeft);
      if (Number.isFinite(parsedScrollLeft)) {
        nav.scrollLeft = parsedScrollLeft;
      }
    }

    const updateScrollState = () => {
      const maxScroll = nav.scrollWidth - nav.clientWidth;
      setCanScrollLeft(nav.scrollLeft > 4);
      setCanScrollRight(maxScroll - nav.scrollLeft > 4);
      window.sessionStorage.setItem(
        PODCAST_TAB_SCROLL_KEY,
        String(nav.scrollLeft),
      );
    };

    updateScrollState();
    nav.addEventListener("scroll", updateScrollState, { passive: true });
    window.addEventListener("resize", updateScrollState);

    return () => {
      window.sessionStorage.setItem(
        PODCAST_TAB_SCROLL_KEY,
        String(nav.scrollLeft),
      );
      nav.removeEventListener("scroll", updateScrollState);
      window.removeEventListener("resize", updateScrollState);
    };
  }, []);

  useEffect(() => {
    const nav = navRef.current;
    const activeTab = activeTabRef.current;
    if (!nav || !activeTab) return;

    if (!hasInitializedTabPositionRef.current) {
      activeTab.scrollIntoView({
        behavior: "auto",
        inline: "center",
        block: "nearest",
      });
      hasInitializedTabPositionRef.current = true;
      return;
    }

    const navRect = nav.getBoundingClientRect();
    const tabRect = activeTab.getBoundingClientRect();
    const isTabOutOfView =
      tabRect.left < navRect.left || tabRect.right > navRect.right;

    if (isTabOutOfView) {
      activeTab.scrollIntoView({
        behavior: "auto",
        inline: "nearest",
        block: "nearest",
      });
    }
  }, [location.pathname, activeTabRef]);

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas font-sans text-text-primary flex flex-col">
      <AppTopNav activeTab="sources" />
      <div
        data-testid="podcast-layout-scroller"
        className={`relative flex-1 min-h-0 overscroll-y-contain ${
          isContainedScroll
            ? "flex flex-col overflow-hidden"
            : "overflow-y-auto"
        }`}
      >
        <div
          className="fixed inset-0 pointer-events-none"
          style={{
            backgroundImage:
              "radial-gradient(circle at 10% 10%, rgb(var(--color-action-secondary-bg-rgb) / 0.08), transparent 40%), radial-gradient(circle at 90% 0%, rgb(var(--color-action-primary-bg-rgb) / 0.08), transparent 35%)",
          }}
        />
        <div
          className="fixed inset-0 opacity-[0.04] pointer-events-none"
          style={{
            backgroundImage: `linear-gradient(rgb(var(--color-border-hover-rgb) / 0.12) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-hover-rgb) / 0.12) 1px, transparent 1px)`,
            backgroundSize: "80px 80px",
          }}
        />

        {/* Header */}
        <header className="sticky top-0 z-40 border-b border-border-default bg-surface-canvas/95 backdrop-blur-xl">
          <div className="max-w-6xl mx-auto px-3 sm:px-4 md:px-6 pt-3 sm:pt-4 pb-0">
            {showHeaderDetails && (
              <div className="flex items-center justify-between mb-2 sm:mb-4">
                <div className="flex items-center gap-4">
                  {showBackButton && (
                    <button
                      onClick={() => navigateBackOr(navigate)}
                      className="w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center bg-surface-card border border-border text-text-secondary hover:text-text-primary hover:bg-surface-raised transition-all group"
                    >
                      <ArrowLeft className="w-4 h-4 sm:w-5 sm:h-5 group-hover:-translate-x-0.5 transition-transform" />
                    </button>
                  )}

                  <div className="flex items-center gap-3">
                    <div className="rounded-xl border border-action-primary-bg/25 bg-action-primary-bg p-2 shadow-sm">
                      <Headphones className="w-5 h-5 text-text-inverse" />
                    </div>
                    <div>
                      <h1 className="text-lg font-serif font-bold leading-tight tracking-wide text-text-primary sm:text-xl">
                        {title || "Podcast"}
                      </h1>
                      <p className="mt-0.5 hidden text-[10px] font-mono uppercase tracking-widest text-text-muted sm:block">
                        Audio Learning
                      </p>
                    </div>
                  </div>
                </div>

                {/* Storage indicator */}
                {storageInfo && (
                  <div className="hidden md:flex items-center gap-2 text-[10px] text-text-muted px-3 py-1.5 bg-surface-card rounded-lg border border-border font-mono uppercase tracking-wider">
                    <HardDrive className="w-3 h-3" />
                    <span>{storageInfo.usedMB} MB</span>
                    <span className="opacity-30">/</span>
                    <span>{storageInfo.quotaMB} MB</span>
                  </div>
                )}
              </div>
            )}

            {/* Nav tabs */}
            <div className="relative">
              {isFromNavPodcastSource && (
                <button
                  type="button"
                  onClick={() => navigate("/nav")}
                  className="mb-2 inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-card/95 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-text-secondary transition hover:text-text-primary hover:bg-surface-raised"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back to Podcast Source</span>
                </button>
              )}
              <nav
                ref={navRef}
                className="flex items-center gap-0.5 sm:gap-1 overflow-x-auto w-full no-scrollbar pb-0"
              >
                <button
                  ref={libraryTabRef}
                  onClick={() => navigate(`/podcast${navOriginQuery}`)}
                  className={`flex-shrink-0 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2.5 sm:py-3 border-b-2 text-[11px] sm:text-xs font-bold uppercase tracking-wider transition-all whitespace-nowrap ${
                    isLibrary
                      ? "border-action-primary-bg text-action-primary-bg"
                      : "border-transparent text-text-muted hover:text-text-primary hover:bg-surface-card rounded-t-lg"
                  }`}
                >
                  <Library className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  <span>Library</span>
                </button>

                <button
                  ref={searchTabRef}
                  onClick={() => navigate(`/podcast/search${navOriginQuery}`)}
                  className={`flex-shrink-0 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2.5 sm:py-3 border-b-2 text-[11px] sm:text-xs font-bold uppercase tracking-wider transition-all whitespace-nowrap ${
                    isSearch
                      ? "border-action-primary-bg text-action-primary-bg"
                      : "border-transparent text-text-muted hover:text-text-primary hover:bg-surface-card rounded-t-lg"
                  }`}
                >
                  <Search className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  <span>Search</span>
                </button>

                <button
                  ref={downloadsTabRef}
                  onClick={() =>
                    navigate(`/podcast/downloads${navOriginQuery}`)
                  }
                  className={`flex-shrink-0 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2.5 sm:py-3 border-b-2 text-[11px] sm:text-xs font-bold uppercase tracking-wider transition-all whitespace-nowrap ${
                    isDownloads
                      ? "border-action-primary-bg text-action-primary-bg"
                      : "border-transparent text-text-muted hover:text-text-primary hover:bg-surface-card rounded-t-lg"
                  }`}
                >
                  <CloudOff className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  <span>Downloads</span>
                  {offlineEpisodes.size > 0 && (
                    <span
                      className={`ml-1 rounded-full px-1.5 py-0.5 text-[9px] font-mono ${isDownloads ? "border border-action-primary-bg/20 bg-action-primary-bg/15 text-action-primary-bg" : "border border-border-default bg-surface-canvas text-text-muted"}`}
                    >
                      {offlineEpisodes.size}
                    </span>
                  )}
                </button>

                <button
                  ref={favoritesTabRef}
                  onClick={() =>
                    navigate(`/podcast/favorites${navOriginQuery}`)
                  }
                  className={`flex-shrink-0 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2.5 sm:py-3 border-b-2 text-[11px] sm:text-xs font-bold uppercase tracking-wider transition-all whitespace-nowrap ${
                    isFavorites
                      ? "border-action-primary-bg text-action-primary-bg"
                      : "border-transparent text-text-muted hover:text-text-primary hover:bg-surface-card rounded-t-lg"
                  }`}
                >
                  <Heart className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  <span>Favorites</span>
                </button>

                <button
                  ref={playlistsTabRef}
                  onClick={() =>
                    navigate(`/podcast/playlists${navOriginQuery}`)
                  }
                  className={`flex-shrink-0 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2.5 sm:py-3 border-b-2 text-[11px] sm:text-xs font-bold uppercase tracking-wider transition-all whitespace-nowrap ${
                    isPlaylists
                      ? "border-action-primary-bg text-action-primary-bg"
                      : "border-transparent text-text-muted hover:text-text-primary hover:bg-surface-card rounded-t-lg"
                  }`}
                >
                  <ListMusic className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  <span>Playlists</span>
                </button>
              </nav>

              {canScrollLeft && (
                <div className="pointer-events-none absolute left-0 top-0 h-full w-7 bg-gradient-to-r from-surface-canvas via-surface-canvas/85 to-transparent sm:hidden" />
              )}
              {canScrollRight && (
                <div className="pointer-events-none absolute right-0 top-0 flex h-full w-10 items-center justify-end bg-gradient-to-l from-surface-canvas via-surface-canvas/90 to-transparent pr-1.5 sm:hidden">
                  <div className="flex items-center gap-1 text-text-muted">
                    <span className="h-1 w-1 rounded-full bg-text-muted" />
                    <ChevronRight className="w-3.5 h-3.5" />
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main content */}
        <main
          data-testid="podcast-layout-main"
          className={`relative z-10 mx-auto w-full max-w-6xl px-3 py-6 sm:px-4 sm:py-8 md:px-6 ${
            isContainedScroll
              ? "flex flex-1 min-h-0 flex-col pb-[calc(1rem+env(safe-area-inset-bottom,0px))] md:pb-6"
              : "pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] md:pb-12"
          }`}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
