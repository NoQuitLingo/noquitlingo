import type { ChangeEvent, ComponentType, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import {
  ChevronLeft,
  ChevronDown,
  Volume2,
  Gauge,
  Cloud,
  Loader2,
  Monitor,
  FolderOpen,
  FileUp,
} from "lucide-react";
import { useGlobalState } from "../context/GlobalContext";
import { probeTranscriptionService } from "../api/podcast";
import {
  createWordbook,
  deleteWordbook,
  getActiveWordbookWords,
  getWordbooks,
  importWordsToWordbook,
  setActiveWordbooks,
  type WordbookSummary,
} from "../api/userSettings";
import {
  exportDesktopDiagnosticsBundle,
  getDesktopRuntimeInfo,
  getDesktopSystemPath,
  pickDesktopDirectory,
  openDesktopLogDirectory,
} from "../utils/desktopBridge";
import { navigateBackOr } from "../utils/navigation";
import AppTopNav from "../components/layout/AppTopNav";

// --- Reusable Components for Scalability ---

interface SettingsSectionProps {
  title: string;
  icon: ComponentType<{ className?: string }>;
  children: ReactNode;
}

const SettingsSection = ({
  title,
  icon: Icon,
  children,
}: SettingsSectionProps) => (
  <div className="bg-bg-surface/95 backdrop-blur-xl border border-border p-4 sm:p-6 md:p-8 rounded-xl sm:rounded-2xl relative overflow-hidden group shadow-xl">
    <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-accent-primary/0 via-accent-primary/30 to-accent-primary/0 opacity-0 group-hover:opacity-100 transition-opacity duration-500" />

    <h2 className="mb-5 sm:mb-8 flex items-center gap-2.5 sm:gap-3 text-lg sm:text-xl font-serif font-bold text-text-primary">
      <div className="p-1.5 sm:p-2 rounded-lg bg-accent-primary/10 border border-accent-primary/20 text-accent-primary">
        <Icon className="w-4 h-4 sm:w-5 sm:h-5" />
      </div>
      {title}
    </h2>

    <div className="space-y-5 sm:space-y-8 divide-y divide-border-default">
      {children}
    </div>
  </div>
);

interface SettingsRowProps {
  title: string;
  description: string;
  children: ReactNode;
  layout?: "stacked" | "inline";
  contentMode?: "split" | "full";
}

const SettingsRow = ({
  title,
  description,
  children,
  layout = "stacked",
  contentMode = "split",
}: SettingsRowProps) => (
  <div className="pt-5 sm:pt-6 first:pt-0">
    {layout === "inline" ? (
      <>
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-medium tracking-wide text-text-primary">
            {title}
          </h3>
          <div className="shrink-0">{children}</div>
        </div>
        <p className="mt-1.5 text-sm font-light leading-relaxed text-text-muted break-words">
          {description}
        </p>
      </>
    ) : contentMode === "full" ? (
      <>
        <h3 className="text-base font-medium tracking-wide text-text-primary">
          {title}
        </h3>
        <p className="mt-1.5 text-sm font-light leading-relaxed text-text-muted break-words">
          {description}
        </p>
        <div className="mt-4 w-full">{children}</div>
      </>
    ) : (
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 sm:gap-6">
        <div className="flex-1">
          <h3 className="text-base font-medium tracking-wide text-text-primary">
            {title}
          </h3>
          <p className="mt-1.5 max-w-lg text-sm font-light leading-relaxed text-text-muted break-words">
            {description}
          </p>
        </div>
        <div className="w-full md:w-auto md:min-w-[220px] shrink-0 flex items-stretch md:justify-end">
          {children}
        </div>
      </div>
    )}
  </div>
);

interface ToggleProps {
  value: boolean;
  onChange: (next: boolean) => void;
}

const Toggle = ({ value, onChange }: ToggleProps) => (
  <button
    type="button"
    onClick={() => onChange(!value)}
    aria-pressed={value}
    className={`relative inline-flex h-8 w-14 items-center rounded-full transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-accent-primary/50 focus:ring-offset-2 focus:ring-offset-bg-base ${
      value
        ? "bg-accent-primary shadow-[0_0_15px_rgba(var(--color-accent-primary-rgb),0.4)]"
        : "bg-bg-surface border border-border"
    }`}
  >
    <span
      className={`${
        value ? "translate-x-7 bg-text-inverse" : "translate-x-1 bg-bg-elevated"
      } inline-block h-6 w-6 transform rounded-full transition-transform duration-300`}
    />
  </button>
);

interface SelectProps {
  options: Array<number | string>;
  value: number | string;
  onChange: (value: number | string) => void;
  mode?: "segmented" | "dropdown";
  getOptionLabel?: (value: number | string) => string;
}

interface WebSettings {
  autoPronounce: boolean;
  autoAddLookupToReview: boolean;
  markerModePrefetchExplanation: boolean;
  activeWordbookWords?: string[];
  podcastSpeed: number;
  podcastKeymapMode?: "standard" | "vim";
  focusListeningQuickMarkEnabled?: boolean;
  unclearMarkAutoReplayCount?: number;
  focusListeningTranscriptRevealOnDemand?: boolean;
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
  transcriptionRemoteEnabled: boolean;
  transcriptionRemoteProvider: "custom" | "aliyun_official" | "faster_whisper";
  transcriptionRemoteUrl: string;
  transcriptionRemoteApiKey?: string;
  transcriptionRemoteAliyunApiKey?: string;
  transcriptionRemoteModel?: string;
  desktopContentDownloadDir?: string;
}

interface DesktopRuntimeInfo {
  platform: string;
  appVersion: string;
  backendMode: string;
  appUrl: string;
  logPath: string;
}

const Select = ({
  options,
  value,
  onChange,
  mode = "segmented",
  getOptionLabel,
}: SelectProps) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPosition, setMenuPosition] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const renderLabel =
    getOptionLabel ||
    ((opt: number | string) =>
      typeof opt === "number" ? `${opt}x` : String(opt));

  useEffect(() => {
    if (mode !== "dropdown" || !open) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const targetNode = event.target as Node;
      const isInsideTrigger = triggerRef.current?.contains(targetNode);
      const isInsideMenu = menuRef.current?.contains(targetNode);
      if (!isInsideTrigger && !isInsideMenu) {
        setOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [mode, open]);

  useEffect(() => {
    if (mode === "dropdown") {
      return;
    }
    setOpen(false);
    setMenuPosition(null);
  }, [mode]);

  useEffect(() => {
    if (mode !== "dropdown" || !open) {
      return;
    }

    const updateMenuPosition = () => {
      const triggerRect = triggerRef.current?.getBoundingClientRect();
      if (!triggerRect) {
        return;
      }

      const viewportPadding = 8;
      const preferredWidth = Math.max(triggerRect.width, 200);
      const width = Math.min(
        preferredWidth,
        window.innerWidth - viewportPadding * 2,
      );
      const left = Math.min(
        Math.max(viewportPadding, triggerRect.left),
        window.innerWidth - width - viewportPadding,
      );

      const spaceBelow =
        window.innerHeight - triggerRect.bottom - viewportPadding;
      const spaceAbove = triggerRect.top - viewportPadding;
      const placeAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
      const maxHeight = Math.max(
        120,
        placeAbove ? spaceAbove - 8 : spaceBelow - 8,
      );
      const top = placeAbove
        ? Math.max(viewportPadding, triggerRect.top - maxHeight - 8)
        : triggerRect.bottom + 8;

      setMenuPosition({ top, left, width, maxHeight });
    };

    updateMenuPosition();
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);
    return () => {
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
    };
  }, [mode, open]);

  if (mode === "dropdown") {
    const selectedLabel = renderLabel(value);

    return (
      <div className="relative w-full md:w-[240px]">
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          className="h-10 sm:h-11 w-full rounded-lg border border-border bg-bg-elevated px-3 pr-9 text-left text-sm text-text-primary transition-colors hover:bg-bg-surface focus:outline-none focus:border-accent-primary/60 focus:ring-2 focus:ring-accent-primary/20"
        >
          <span className="flex h-full items-center">
            <span className="truncate pr-2">{selectedLabel}</span>
          </span>
          <ChevronDown
            className={`pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted transition-transform duration-200 ${open ? "rotate-180" : ""}`}
          />
        </button>

        {open && menuPosition
          ? createPortal(
              <div
                ref={menuRef}
                className="fixed z-[80] rounded-lg border border-border bg-bg-surface shadow-lg"
                style={{
                  top: menuPosition.top,
                  left: menuPosition.left,
                  width: menuPosition.width,
                }}
              >
                <div
                  className="overflow-y-auto p-1"
                  style={{ maxHeight: menuPosition.maxHeight }}
                >
                  {options.map((opt) => {
                    const isSelected = value === opt;
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => {
                          onChange(opt);
                          setOpen(false);
                        }}
                        className={`flex w-full items-center rounded-md px-3 py-2 text-left text-sm transition-colors ${
                          isSelected
                            ? "bg-accent-primary/10 text-text-primary"
                            : "text-text-primary hover:bg-bg-elevated"
                        }`}
                      >
                        <span className="truncate">{renderLabel(opt)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>,
              document.body,
            )
          : null}
      </div>
    );
  }

  return (
    <div
      className={`grid w-full gap-2 bg-bg-elevated rounded-xl p-1.5 border border-border sm:w-auto sm:flex sm:flex-wrap sm:items-center ${
        options.length <= 2 ? "grid-cols-2" : "grid-cols-3"
      }`}
    >
      {options.map((opt) => (
        <button
          type="button"
          key={opt}
          onClick={() => onChange(opt)}
          className={`w-full sm:w-auto px-3 sm:px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider rounded-lg transition-colors active:scale-95 ${
            value === opt
              ? "bg-accent-primary text-text-inverse shadow-lg shadow-accent-primary/20"
              : "text-text-muted hover:bg-bg-base hover:text-text-primary"
          }`}
        >
          {renderLabel(opt)}
        </button>
      ))}
    </div>
  );
};

// --- Main Page ---

const SettingsPage = () => {
  const navigate = useNavigate();
  const [probeLoading, setProbeLoading] = useState(false);
  const [probeMessage, setProbeMessage] = useState<string>("");
  const [probeSuccess, setProbeSuccess] = useState<boolean | null>(null);
  const [desktopInfoLoading, setDesktopInfoLoading] = useState(true);
  const [desktopInfo, setDesktopInfo] = useState<DesktopRuntimeInfo | null>(
    null,
  );
  const [desktopDownloadsPath, setDesktopDownloadsPath] = useState("");
  const [desktopActionMessage, setDesktopActionMessage] = useState("");
  const [wordbooks, setWordbooks] = useState<WordbookSummary[]>([]);
  const [wordbookMessage, setWordbookMessage] = useState("");
  const [wordbookBusy, setWordbookBusy] = useState(false);
  const [wordbookDeleteTarget, setWordbookDeleteTarget] =
    useState<WordbookSummary | null>(null);
  const {
    state: { settings },
    actions: { updateSetting },
  } = useGlobalState() as {
    state: { settings: WebSettings };
    actions: { updateSetting: (key: string, value: unknown) => void };
  };

  const SPEED_OPTIONS: number[] = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const KEYMAP_OPTIONS: Array<"standard" | "vim"> = ["standard", "vim"];
  const REPLAY_COUNT_OPTIONS: number[] = [0, 1, 2, 3, 4, 5];
  const getReplayCountLabel = (value: number | string) => {
    const count =
      typeof value === "number" ? value : Number.parseInt(String(value), 10);
    if (!Number.isFinite(count) || count <= 0) {
      return "0 (mark only)";
    }
    return `${count} ${count === 1 ? "loop" : "loops"}`;
  };
  const activeWordbooks = wordbooks.filter((book) => book.is_active);
  const activeWordbookCount = activeWordbooks.length;
  const activeWordbookNames = activeWordbooks.map((book) => book.name);
  const contentDownloadDir = settings.desktopContentDownloadDir?.trim() || "";
  const effectiveDownloadDir =
    contentDownloadDir || desktopDownloadsPath || "system Downloads folder";
  const audiobookDownloadDir =
    effectiveDownloadDir === "system Downloads folder"
      ? "<system Downloads>/audiobooks"
      : `${effectiveDownloadDir.replace(/[\\/]$/, "")}/audiobooks`;

  const syncActiveWordsToGlobal = async () => {
    const activeWordsResponse = await getActiveWordbookWords();
    const nextWords = Array.isArray(activeWordsResponse?.words)
      ? activeWordsResponse.words
      : [];
    updateSetting("activeWordbookWords", nextWords);
  };

  const refreshWordbooks = async () => {
    const response = await getWordbooks();
    const items = Array.isArray(response?.items) ? response.items : [];
    setWordbooks(items);
  };

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const runtimeInfo = await getDesktopRuntimeInfo();
        if (!cancelled && runtimeInfo) {
          setDesktopInfo(runtimeInfo);
        }
      } finally {
        if (!cancelled) {
          setDesktopInfoLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (desktopInfoLoading) {
      return;
    }

    let cancelled = false;

    (async () => {
      const fallbackDir = await getDesktopSystemPath("downloads");
      if (cancelled) {
        return;
      }

      if (fallbackDir) {
        setDesktopDownloadsPath(fallbackDir);
      }

      if (fallbackDir && !settings.desktopContentDownloadDir) {
        updateSetting("desktopContentDownloadDir", fallbackDir);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [desktopInfoLoading, settings.desktopContentDownloadDir, updateSetting]);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        await refreshWordbooks();
        await syncActiveWordsToGlobal();
      } catch (error) {
        if (!cancelled) {
          console.error("Failed to load wordbooks:", error);
          setWordbookMessage("Failed to load wordbooks.");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!wordbookDeleteTarget) {
      return;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [wordbookDeleteTarget]);

  useEffect(() => {
    if (!wordbookDeleteTarget || wordbookBusy) {
      return;
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setWordbookDeleteTarget(null);
      }
    };

    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [wordbookDeleteTarget, wordbookBusy]);

  const handleProbeTranscriptionService = async () => {
    const provider = settings.transcriptionRemoteProvider || "aliyun_official";
    const remoteUrl = settings.transcriptionRemoteUrl.trim();
    const apiKey = (
      provider === "aliyun_official"
        ? settings.transcriptionRemoteAliyunApiKey || ""
        : provider === "custom"
          ? settings.transcriptionRemoteApiKey || ""
          : ""
    ).trim();
    const remoteModel = (settings.transcriptionRemoteModel || "").trim();

    if (provider === "custom" && !remoteUrl) {
      setProbeSuccess(false);
      setProbeMessage("Please provide a server URL first.");
      return;
    }

    if (provider === "aliyun_official" && !apiKey) {
      setProbeSuccess(false);
      setProbeMessage("Please provide an Aliyun API key first.");
      return;
    }

    setProbeLoading(true);
    setProbeMessage("");
    setProbeSuccess(null);

    try {
      const result = await probeTranscriptionService(
        provider === "custom" ? remoteUrl : null,
        provider === "faster_whisper" ? null : apiKey || null,
        provider,
        provider === "aliyun_official" ? remoteModel || null : null,
      );
      setProbeSuccess(Boolean(result?.ok));
      setProbeMessage(result?.message || "Probe finished.");
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "Probe failed. Please check server URL and network.";
      setProbeSuccess(false);
      setProbeMessage(message);
    } finally {
      setProbeLoading(false);
    }
  };

  const deriveWordbookNameFromFile = (fileName: string) => {
    const withoutExtension = fileName.replace(/\.[^.]+$/, "").trim();
    const normalized = withoutExtension
      .replace(/[\s_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return normalized || "Imported Wordbook";
  };

  const handleImportWordbookFile = async (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.currentTarget.value = "";
    if (!file) {
      return;
    }

    setWordbookBusy(true);
    try {
      const expectedName = deriveWordbookNameFromFile(file.name);
      let targetBook = wordbooks.find(
        (book) => book.name.toLowerCase() === expectedName.toLowerCase(),
      );

      if (!targetBook) {
        const created = await createWordbook(expectedName);
        targetBook = created.item;
      }

      const result = await importWordsToWordbook(targetBook.id, file);
      const currentActiveIds = wordbooks
        .filter((book) => book.is_active)
        .map((book) => book.id);
      const nextActiveIds = Array.from(
        new Set([...currentActiveIds, targetBook.id]),
      );
      await setActiveWordbooks(nextActiveIds);
      await refreshWordbooks();
      await syncActiveWordsToGlobal();
      setWordbookMessage(
        `Imported ${result.imported_count} new words into "${targetBook.name}".`,
      );
    } catch (error) {
      console.error("Failed to import wordbook file:", error);
      setWordbookMessage(
        error instanceof Error ? error.message : "Import failed.",
      );
    } finally {
      setWordbookBusy(false);
    }
  };

  const handleToggleActiveWordbook = async (bookId: number) => {
    const currentActiveIds = wordbooks
      .filter((book) => book.is_active)
      .map((book) => book.id);
    const isCurrentlyActive = currentActiveIds.includes(bookId);
    const nextActiveIds = isCurrentlyActive
      ? currentActiveIds.filter((id) => id !== bookId)
      : [...currentActiveIds, bookId];

    setWordbookBusy(true);
    try {
      await setActiveWordbooks(nextActiveIds);
      await refreshWordbooks();
      await syncActiveWordsToGlobal();
      setWordbookMessage("Active wordbooks updated.");
    } catch (error) {
      console.error("Failed to update active wordbooks:", error);
      setWordbookMessage(
        error instanceof Error ? error.message : "Update failed.",
      );
    } finally {
      setWordbookBusy(false);
    }
  };

  const handleDeleteWordbook = async () => {
    if (!wordbookDeleteTarget) {
      return;
    }

    const target = wordbookDeleteTarget;
    setWordbookBusy(true);
    try {
      await deleteWordbook(target.id);
      await refreshWordbooks();
      await syncActiveWordsToGlobal();
      setWordbookMessage(`Deleted "${target.name}".`);
      setWordbookDeleteTarget(null);
    } catch (error) {
      console.error("Failed to delete wordbook:", error);
      setWordbookMessage(
        error instanceof Error ? error.message : "Delete failed.",
      );
    } finally {
      setWordbookBusy(false);
    }
  };

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-bg-base font-sans text-text-primary flex flex-col">
      <AppTopNav activeTab="settings" />
      <div className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
        {/* Background Ambience */}
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
        <div className="fixed inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 opacity-[0.02] pointer-events-none"
          style={{
            backgroundImage: `linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)`,
            backgroundSize: "80px 80px",
          }}
        />

        <div className="relative z-10 mx-auto max-w-3xl p-4 sm:p-6 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:p-12 md:pb-12">
          {/* Header */}
          <header className="mb-8 sm:mb-12 flex items-start gap-3 sm:gap-6">
            <button
              onClick={() => navigateBackOr(navigate)}
              className="mt-0.5 h-10 w-10 sm:h-12 sm:w-12 rounded-full flex items-center justify-center bg-bg-surface border border-border text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-all group"
            >
              <ChevronLeft className="w-4 h-4 sm:w-5 sm:h-5 group-hover:-translate-x-0.5 transition-transform" />
            </button>
            <div className="min-w-0">
              <h1 className="text-2xl sm:text-4xl md:text-5xl font-serif font-bold tracking-tight text-text-primary leading-tight">
                System Settings
              </h1>
              <div className="flex items-center gap-2 sm:gap-3 mt-2 sm:mt-3">
                <div className="h-px w-6 sm:w-8 bg-accent-primary/50" />
                <p className="text-[10px] sm:text-xs text-accent-primary font-mono uppercase tracking-[0.18em] sm:tracking-widest leading-tight">
                  Configuration & Preferences
                </p>
              </div>
            </div>
          </header>

          <div className="space-y-8 animate-in slide-in-from-bottom-10 duration-700">
            {/* General Settings */}
            <SettingsSection title="General Preferences" icon={Volume2}>
              <SettingsRow
                title="Auto-Pronunciation"
                description="Automatically play audio pronunciation when clicking words in Reading Mode or Sentence Study."
                layout="inline"
              >
                <Toggle
                  value={settings.autoPronounce}
                  onChange={(val) => updateSetting("autoPronounce", val)}
                />
              </SettingsRow>
              <SettingsRow
                title="Auto Add Lookup to Review"
                description="When you click query words/phrases in Reading, automatically add them to the review queue by sentence context."
                layout="inline"
              >
                <Toggle
                  value={settings.autoAddLookupToReview}
                  onChange={(val) =>
                    updateSetting("autoAddLookupToReview", val)
                  }
                />
              </SettingsRow>
              <SettingsRow
                title="Marker Mode Prefetch Explanation"
                description="In Reading Marker Mode, prefetch stage-1 context explanation for marked words/collocations so later click-to-learn opens faster."
                layout="inline"
              >
                <Toggle
                  value={settings.markerModePrefetchExplanation}
                  onChange={(val) =>
                    updateSetting("markerModePrefetchExplanation", val)
                  }
                />
              </SettingsRow>

              <SettingsRow
                title="Backend Override"
                description="When enabled, API and WebSocket calls use a custom backend origin instead of runtime defaults."
                layout="inline"
              >
                <Toggle
                  value={settings.backendOverrideEnabled ?? false}
                  onChange={(val) =>
                    updateSetting("backendOverrideEnabled", val)
                  }
                />
              </SettingsRow>

              {settings.backendOverrideEnabled ? (
                <SettingsRow
                  title="Backend Base URL"
                  description="Ingress origin only (example: https://your-domain.com). Do not include /api path."
                >
                  <input
                    type="url"
                    value={settings.backendBaseUrl || ""}
                    onChange={(e) =>
                      updateSetting("backendBaseUrl", e.target.value)
                    }
                    placeholder="https://your-domain.com"
                    className="bg-bg-elevated border border-border rounded-lg px-4 py-2 text-sm text-text-primary focus:outline-none focus:border-accent-primary w-full sm:max-w-xs font-mono"
                  />
                </SettingsRow>
              ) : null}

              <SettingsRow
                title="Shared Wordbooks"
                description="Import a txt/csv file to create or update a wordbook. The file name is used as the wordbook name."
                contentMode="full"
              >
                <div className="w-full space-y-3">
                  <label
                    className={`h-10 w-full inline-flex items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors ${
                      wordbookBusy
                        ? "cursor-not-allowed border-border bg-bg-surface/70 text-text-muted"
                        : "cursor-pointer border-border bg-bg-elevated text-text-primary hover:bg-bg-surface"
                    }`}
                  >
                    <FileUp className="h-4 w-4" />
                    {wordbookBusy ? "Importing..." : "Import Wordbook File"}
                    <input
                      type="file"
                      accept=".txt,.csv,text/plain,text/csv"
                      onChange={handleImportWordbookFile}
                      disabled={wordbookBusy}
                      className="hidden"
                    />
                  </label>

                  <p className="text-xs text-text-muted">
                    File name becomes wordbook name automatically. Re-importing
                    the same file name updates that wordbook.
                  </p>

                  {activeWordbookCount > 0 ? (
                    <div className="rounded-lg border border-border bg-bg-elevated/40 px-3 py-2 text-xs text-text-muted break-words">
                      <span className="text-text-primary">
                        {activeWordbookCount}
                      </span>{" "}
                      active wordbook{activeWordbookCount > 1 ? "s" : ""}:{" "}
                      <span className="text-text-primary">
                        {activeWordbookNames.join(", ")}
                      </span>
                    </div>
                  ) : null}

                  <div className="rounded-lg border border-border bg-bg-elevated/30 overflow-hidden">
                    {wordbooks.length === 0 ? (
                      <div className="px-3 py-3 text-sm text-text-muted">
                        No wordbooks yet. Import a file to create one.
                      </div>
                    ) : (
                      <div className="max-h-64 overflow-y-auto divide-y divide-border">
                        {wordbooks.map((book) => (
                          <div
                            key={book.id}
                            className="px-3 py-2.5 flex items-center gap-3"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm text-text-primary">
                                {book.name}
                              </div>
                              <div className="text-xs text-text-muted">
                                {book.word_count} words
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  void handleToggleActiveWordbook(book.id);
                                }}
                                disabled={wordbookBusy}
                                className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                                  book.is_active
                                    ? "border-accent-primary/30 bg-accent-primary/10 text-accent-primary"
                                    : "border-border text-text-muted hover:text-text-primary hover:bg-bg-surface"
                                } disabled:cursor-not-allowed`}
                              >
                                {book.is_active ? "Enabled" : "Enable"}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setWordbookDeleteTarget(book);
                                }}
                                disabled={wordbookBusy}
                                className="rounded-md border border-border px-2.5 py-1 text-xs text-text-muted transition-colors hover:border-semantic-danger/40 hover:bg-semantic-danger/10 hover:text-semantic-danger disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                Delete
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="text-xs text-text-muted">
                    Active words total:{" "}
                    {settings.activeWordbookWords?.length || 0}
                  </div>

                  {wordbookMessage ? (
                    <div className="text-xs text-accent-primary">
                      {wordbookMessage}
                    </div>
                  ) : null}
                </div>
              </SettingsRow>
            </SettingsSection>

            {/* Podcast Settings */}
            <SettingsSection title="Podcast Defaults" icon={Gauge}>
              <SettingsRow
                title="Default Playback Speed"
                description="Set the preferred playback speed for all podcast episodes. This will be applied when starting a new episode."
              >
                <Select
                  options={SPEED_OPTIONS}
                  value={settings.podcastSpeed}
                  mode="dropdown"
                  onChange={(val) =>
                    updateSetting(
                      "podcastSpeed",
                      typeof val === "number" ? val : 1,
                    )
                  }
                />
              </SettingsRow>

              <SettingsRow
                title="Intensive Shortcut Mode"
                description="Choose keyboard behavior for podcast intensive listening. Standard uses common keys, Vim enables j/k movement and quick jump flow."
              >
                <Select
                  options={KEYMAP_OPTIONS}
                  value={settings.podcastKeymapMode || "vim"}
                  onChange={(val) =>
                    updateSetting(
                      "podcastKeymapMode",
                      val === "vim" ? "vim" : "standard",
                    )
                  }
                />
              </SettingsRow>

              <SettingsRow
                title="Focus Listening Quick Mark"
                description="Enable M shortcut to mark unclear sentences and trigger auto replay in Focus Listening mode."
                layout="inline"
              >
                <Toggle
                  value={settings.focusListeningQuickMarkEnabled ?? true}
                  onChange={(val) =>
                    updateSetting("focusListeningQuickMarkEnabled", val)
                  }
                />
              </SettingsRow>

              <SettingsRow
                title="Unclear Auto Replay Count"
                description="How many loops to replay the unclear sentence after pressing M. 0 means mark only."
              >
                <Select
                  options={REPLAY_COUNT_OPTIONS}
                  value={settings.unclearMarkAutoReplayCount ?? 2}
                  mode="dropdown"
                  getOptionLabel={getReplayCountLabel}
                  onChange={(val) =>
                    updateSetting(
                      "unclearMarkAutoReplayCount",
                      typeof val === "number" ? val : 2,
                    )
                  }
                />
              </SettingsRow>

              <SettingsRow
                title="Transcript On-Demand In Review"
                description="Keep transcript hidden by default in unclear-mark review and reveal only when needed."
                layout="inline"
              >
                <Toggle
                  value={
                    settings.focusListeningTranscriptRevealOnDemand ?? true
                  }
                  onChange={(val) =>
                    updateSetting("focusListeningTranscriptRevealOnDemand", val)
                  }
                />
              </SettingsRow>
            </SettingsSection>

            {/* Transcription Settings */}
            <SettingsSection title="Transcription Service" icon={Cloud}>
              <SettingsRow
                title="Remote Transcription"
                description="Offload transcription to a remote GPU server. Useful if running on a low-power device."
                layout="inline"
              >
                <Toggle
                  value={settings.transcriptionRemoteEnabled}
                  onChange={(val) =>
                    updateSetting("transcriptionRemoteEnabled", val)
                  }
                />
              </SettingsRow>

              {settings.transcriptionRemoteEnabled && (
                <>
                  <SettingsRow
                    title="Provider"
                    description="Choose self-hosted endpoint, Aliyun official API, or local faster-whisper override."
                  >
                    <div className="w-full grid grid-cols-3 gap-1.5 sm:gap-2 rounded-xl border border-border-default bg-bg-base p-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          updateSetting("transcriptionRemoteProvider", "custom")
                        }
                        className={`w-full px-2 sm:px-4 py-2 text-[10px] sm:text-xs font-mono font-bold uppercase tracking-wide sm:tracking-wider rounded-lg transition-colors active:scale-95 ${
                          settings.transcriptionRemoteProvider === "custom"
                            ? "bg-accent-primary text-text-inverse shadow-lg shadow-accent-primary/20"
                            : "text-text-muted hover:text-text-primary hover:bg-bg-surface"
                        }`}
                      >
                        <span className="sm:hidden">Custom</span>
                        <span className="hidden sm:inline">Custom Server</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateSetting(
                            "transcriptionRemoteProvider",
                            "aliyun_official",
                          )
                        }
                        className={`w-full px-2 sm:px-4 py-2 text-[10px] sm:text-xs font-mono font-bold uppercase tracking-wide sm:tracking-wider rounded-lg transition-colors active:scale-95 ${
                          settings.transcriptionRemoteProvider ===
                          "aliyun_official"
                            ? "bg-accent-primary text-text-inverse shadow-lg shadow-accent-primary/20"
                            : "text-text-muted hover:text-text-primary hover:bg-bg-surface"
                        }`}
                      >
                        <span className="sm:hidden">Aliyun</span>
                        <span className="hidden sm:inline">
                          Aliyun Official
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateSetting(
                            "transcriptionRemoteProvider",
                            "faster_whisper",
                          )
                        }
                        className={`w-full px-2 sm:px-4 py-2 text-[10px] sm:text-xs font-mono font-bold uppercase tracking-wide sm:tracking-wider rounded-lg transition-colors active:scale-95 ${
                          settings.transcriptionRemoteProvider ===
                          "faster_whisper"
                            ? "bg-accent-primary text-text-inverse shadow-lg shadow-accent-primary/20"
                            : "text-text-muted hover:text-text-primary hover:bg-bg-surface"
                        }`}
                      >
                        <span className="sm:hidden">Faster</span>
                        <span className="hidden sm:inline">Faster Whisper</span>
                      </button>
                    </div>
                  </SettingsRow>

                  {settings.transcriptionRemoteProvider === "custom" && (
                    <SettingsRow
                      title="Server URL"
                      description="The full URL of the remote transcription endpoint (e.g. http://192.168.1.100:8000/transcribe)."
                    >
                      <input
                        type="text"
                        value={settings.transcriptionRemoteUrl}
                        onChange={(e) =>
                          updateSetting(
                            "transcriptionRemoteUrl",
                            e.target.value,
                          )
                        }
                        placeholder="http://server:port/transcribe"
                        className="bg-bg-elevated border border-border rounded-lg px-4 py-2 text-sm text-text-primary focus:outline-none focus:border-accent-primary w-full sm:max-w-xs font-mono"
                      />
                    </SettingsRow>
                  )}

                  {settings.transcriptionRemoteProvider !==
                    "faster_whisper" && (
                    <SettingsRow
                      title="API Key"
                      description={
                        settings.transcriptionRemoteProvider ===
                        "aliyun_official"
                          ? "Required DashScope API key for Aliyun Bailian official API."
                          : "Optional API key if the remote server requires authentication."
                      }
                    >
                      <input
                        type="password"
                        value={
                          settings.transcriptionRemoteProvider ===
                          "aliyun_official"
                            ? settings.transcriptionRemoteAliyunApiKey || ""
                            : settings.transcriptionRemoteApiKey || ""
                        }
                        onChange={(e) => {
                          if (
                            settings.transcriptionRemoteProvider ===
                            "aliyun_official"
                          ) {
                            updateSetting(
                              "transcriptionRemoteAliyunApiKey",
                              e.target.value,
                            );
                          } else {
                            updateSetting(
                              "transcriptionRemoteApiKey",
                              e.target.value,
                            );
                          }
                        }}
                        placeholder="sk-..."
                        className="bg-bg-elevated border border-border rounded-lg px-4 py-2 text-sm text-text-primary focus:outline-none focus:border-accent-primary w-full sm:max-w-xs font-mono"
                      />
                    </SettingsRow>
                  )}

                  {settings.transcriptionRemoteProvider ===
                    "aliyun_official" && (
                    <SettingsRow
                      title="ASR Model"
                      description="Aliyun transcription model id, e.g. fun-asr."
                    >
                      <input
                        type="text"
                        value={settings.transcriptionRemoteModel || "fun-asr"}
                        onChange={(e) =>
                          updateSetting(
                            "transcriptionRemoteModel",
                            e.target.value,
                          )
                        }
                        placeholder="fun-asr"
                        className="bg-bg-elevated border border-border rounded-lg px-4 py-2 text-sm text-text-primary focus:outline-none focus:border-accent-primary w-full sm:max-w-xs font-mono"
                      />
                    </SettingsRow>
                  )}

                  <SettingsRow
                    title="Connection Probe"
                    description="Manually test whether the configured server URL is reachable."
                  >
                    <button
                      onClick={handleProbeTranscriptionService}
                      disabled={probeLoading}
                      className="inline-flex items-center gap-2 bg-accent-primary/20 hover:bg-accent-primary/30 disabled:opacity-60 disabled:cursor-not-allowed border border-accent-primary/40 text-accent-primary rounded-lg px-4 py-2 text-sm font-medium transition-colors"
                    >
                      {probeLoading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Checking...
                        </>
                      ) : (
                        "Check Now"
                      )}
                    </button>
                  </SettingsRow>

                  {probeMessage && (
                    <div
                      className={`pt-2 text-sm ${
                        probeSuccess === null
                          ? "text-text-secondary"
                          : probeSuccess
                            ? "text-semantic-success"
                            : "text-semantic-danger"
                      }`}
                    >
                      {probeMessage}
                    </div>
                  )}
                </>
              )}
            </SettingsSection>

            {(desktopInfoLoading || desktopInfo) && (
              <SettingsSection title="Desktop Runtime" icon={Monitor}>
                {desktopInfoLoading && (
                  <div className="pt-2 text-sm text-text-secondary">
                    Loading runtime info...
                  </div>
                )}

                {desktopInfo && (
                  <>
                    <SettingsRow
                      title="App Version"
                      description="Desktop shell build version currently running."
                    >
                      <span className="text-sm font-mono text-text-primary">
                        {desktopInfo.appVersion}
                      </span>
                    </SettingsRow>

                    <SettingsRow
                      title="Platform"
                      description="Current operating system detected by desktop runtime."
                    >
                      <span className="text-sm font-mono text-text-primary">
                        {desktopInfo.platform}
                      </span>
                    </SettingsRow>

                    <SettingsRow
                      title="Backend Mode"
                      description="Desktop backend startup strategy in effect."
                    >
                      <span className="text-sm font-mono text-text-primary">
                        {desktopInfo.backendMode}
                      </span>
                    </SettingsRow>

                    <SettingsRow
                      title="Open Log Folder"
                      description="Open desktop runtime logs for diagnostics and support."
                    >
                      <button
                        onClick={() => {
                          void openDesktopLogDirectory();
                        }}
                        className="inline-flex items-center gap-2 bg-bg-surface hover:bg-bg-elevated border border-border text-text-primary rounded-lg px-4 py-2 text-sm font-medium transition-colors"
                      >
                        <FolderOpen className="w-4 h-4" />
                        Open Logs
                      </button>
                    </SettingsRow>

                    <SettingsRow
                      title="Export Diagnostics"
                      description="Generate a diagnostics bundle with runtime metadata and desktop logs for troubleshooting."
                    >
                      <button
                        onClick={async () => {
                          const exportedPath =
                            await exportDesktopDiagnosticsBundle();
                          if (exportedPath) {
                            setDesktopActionMessage(
                              `Diagnostics exported: ${exportedPath}`,
                            );
                          } else {
                            setDesktopActionMessage(
                              "Diagnostics export cancelled or failed.",
                            );
                          }
                        }}
                        className="inline-flex items-center gap-2 bg-bg-surface hover:bg-bg-elevated border border-border text-text-primary rounded-lg px-4 py-2 text-sm font-medium transition-colors"
                      >
                        <FolderOpen className="w-4 h-4" />
                        Export Bundle
                      </button>
                    </SettingsRow>

                    <SettingsRow
                      title="Content Download Directory"
                      description={`Unified base directory for all learning downloads (reading, podcast, audiobook). Current path: ${effectiveDownloadDir}. AudioBook files are always loaded from: ${audiobookDownloadDir}. Files are organized into subfolders automatically.`}
                    >
                      <div className="flex items-center gap-2">
                        <button
                          onClick={async () => {
                            const selected = await pickDesktopDirectory(
                              "Choose content download directory",
                            );
                            if (selected) {
                              updateSetting(
                                "desktopContentDownloadDir",
                                selected,
                              );
                              setDesktopActionMessage(
                                "Content download directory updated. Applied automatically.",
                              );
                            }
                          }}
                          className="inline-flex items-center gap-2 bg-bg-surface hover:bg-bg-elevated border border-border text-text-primary rounded-lg px-4 py-2 text-sm font-medium transition-colors"
                        >
                          <FolderOpen className="w-4 h-4" />
                          Choose Folder
                        </button>
                      </div>
                    </SettingsRow>

                    {desktopActionMessage ? (
                      <div className="text-xs text-text-secondary font-mono truncate">
                        {desktopActionMessage}
                      </div>
                    ) : null}
                  </>
                )}
              </SettingsSection>
            )}
          </div>
        </div>
      </div>

      {wordbookDeleteTarget
        ? createPortal(
            <div className="fixed inset-0 z-[90] flex items-center justify-center p-4">
              <button
                type="button"
                aria-label="Close delete confirmation"
                onClick={() => {
                  if (!wordbookBusy) {
                    setWordbookDeleteTarget(null);
                  }
                }}
                className="absolute inset-0 bg-bg-base/60 backdrop-blur-sm"
              />
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="delete-wordbook-title"
                className="relative w-full max-w-md rounded-2xl border border-border bg-bg-surface shadow-2xl"
              >
                <div className="border-b border-border px-5 py-4">
                  <h3
                    id="delete-wordbook-title"
                    className="text-lg font-semibold text-text-primary"
                  >
                    Delete Wordbook
                  </h3>
                </div>
                <div className="px-5 py-4 text-sm text-text-muted leading-relaxed">
                  Delete wordbook{" "}
                  <span className="text-text-primary">
                    {wordbookDeleteTarget.name}
                  </span>
                  ? This cannot be undone.
                </div>
                <div className="flex justify-end gap-2 border-t border-border bg-bg-elevated/40 px-5 py-4">
                  <button
                    type="button"
                    onClick={() => setWordbookDeleteTarget(null)}
                    disabled={wordbookBusy}
                    className="rounded-lg border border-border bg-bg-surface px-3 py-2 text-sm text-text-primary transition-colors hover:bg-bg-elevated disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleDeleteWordbook();
                    }}
                    disabled={wordbookBusy}
                    className="rounded-lg border border-semantic-danger/40 bg-semantic-danger/10 px-3 py-2 text-sm text-semantic-danger transition-colors hover:bg-semantic-danger/15 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {wordbookBusy ? "Deleting..." : "Delete"}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
};

export default SettingsPage;
