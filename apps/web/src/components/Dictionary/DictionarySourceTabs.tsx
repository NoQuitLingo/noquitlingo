import type { ReactNode } from "react";

export function DictionarySourceTabs({
  tabs,
  activeTab,
  onSelect,
  hideScrollbar = false,
  children,
}: {
  tabs: readonly { key: string; label: string }[];
  activeTab: string | null;
  onSelect: (tab: string) => void;
  hideScrollbar?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="sticky top-0 z-10 shrink-0 bg-surface-canvas/95 px-4 pt-2 backdrop-blur-xl md:bg-surface-canvas md:backdrop-blur-none">
      <div className="flex items-stretch gap-2">
        {tabs.length > 0 && (
          <div
            className={`flex min-w-0 flex-1 gap-2 overflow-x-auto overscroll-x-contain pb-1 ${hideScrollbar ? "reading-dictionary-tab-scrollbar" : "custom-scrollbar"} ${children ? "border-e border-border-subtle" : ""}`}
          >
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                aria-pressed={activeTab === tab.key}
                onClick={() => onSelect(tab.key)}
                className={`min-w-[7.5rem] max-w-[10rem] flex-none rounded-t-lg border-b-2 py-2 text-[10px] font-bold uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring ${
                  activeTab === tab.key
                    ? "border-action-primary-bg bg-action-primary-bg/5 text-action-primary-bg"
                    : "border-transparent text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
                }`}
                title={tab.label}
              >
                <span className="block truncate px-2">{tab.label}</span>
              </button>
            ))}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
