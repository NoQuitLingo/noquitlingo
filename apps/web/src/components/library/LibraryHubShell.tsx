import type { ReactNode } from "react";
import { Search, X } from "lucide-react";

import AppTopNav from "../layout/AppTopNav";
import {
  LibraryCategoryNav,
  type LibraryCategoryId,
} from "./LibraryCategoryNav";

export function LibraryHubShell({
  activeCategory,
  children,
  className = "",
  viewportClassName = "h-safe-viewport",
}: {
  activeCategory: LibraryCategoryId;
  children: ReactNode;
  className?: string;
  viewportClassName?: "h-safe-viewport" | "h-safe-viewport-titlebar";
}) {
  return (
    <div
      className={`relative flex ${viewportClassName} flex-col overflow-hidden bg-surface-canvas font-sans text-text-primary lg:bg-surface-desktopCanvas ${className}`}
    >
      <AppTopNav activeTab="library" />
      <LibraryCategoryNav activeCategory={activeCategory} />
      {children}
    </div>
  );
}

export function LibraryHubContent({
  children,
  className = "",
  title,
}: {
  children: ReactNode;
  className?: string;
  title: string;
}) {
  return (
    <main
      className={`relative z-10 mx-auto w-full max-w-7xl px-4 py-5 sm:px-6 sm:py-6 lg:px-8 ${className}`}
    >
      <h1 className="sr-only">{title}</h1>
      {children}
    </main>
  );
}

export function LibraryHubSearchInput({
  ariaLabel,
  clearLabel,
  clearTitle,
  onChange,
  placeholder,
  value,
}: {
  ariaLabel: string;
  clearLabel: string;
  clearTitle: string;
  onChange: (value: string) => void;
  placeholder: string;
  value: string;
}) {
  return (
    <label className="group flex h-10 w-full items-center gap-2.5 rounded-full border border-border-default bg-surface-card px-3 transition-colors focus-within:border-action-primary-bg/45 focus-within:ring-2 focus-within:ring-action-primary-bg/10">
      <Search
        className="h-4 w-4 shrink-0 text-text-muted transition-colors group-focus-within:text-action-primary-bg"
        aria-hidden="true"
      />
      <input
        type="search"
        aria-label={ariaLabel}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="no-native-search-cancel h-full min-w-0 flex-1 appearance-none bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted"
      />
      {value.trim() ? (
        <button
          type="button"
          aria-label={clearLabel}
          title={clearTitle}
          onClick={() => onChange("")}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-action-primary-bg/25"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </label>
  );
}

export function LibraryHubToolbar({
  actions,
  className = "",
  search,
  summary,
}: {
  actions?: ReactNode;
  className?: string;
  search?: ReactNode;
  summary: ReactNode;
}) {
  return (
    <header
      className={`mb-5 grid grid-cols-1 items-center gap-3 sm:mb-6 sm:grid-cols-[minmax(0,1fr)_auto] ${
        search ? "lg:grid-cols-[minmax(0,1fr)_minmax(16rem,24rem)_auto]" : ""
      } ${className}`}
    >
      <div className="min-w-0">{summary}</div>
      {search ? (
        <div className="order-3 min-w-0 sm:col-span-2 lg:order-none lg:col-span-1">
          {search}
        </div>
      ) : null}
      {actions ? (
        <div className="flex shrink-0 items-center justify-start gap-2 sm:justify-end">
          {actions}
        </div>
      ) : null}
    </header>
  );
}
