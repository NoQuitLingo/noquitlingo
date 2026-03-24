import type { ChangeEvent, ComponentType, ReactNode } from "react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChevronLeft,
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
  <div className="bg-bg-surface/95 backdrop-blur-xl border border-border p-8 rounded-2xl relative overflow-hidden group shadow-xl">
    <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-accent-primary/0 via-accent-primary/30 to-accent-primary/0 opacity-0 group-hover:opacity-100 transition-opacity duration-500" />

    <h2 className="mb-8 flex items-center gap-3 text-xl font-serif font-bold text-text-primary">
      <div className="p-2 rounded-lg bg-accent-primary/10 border border-accent-primary/20 text-accent-primary">
        <Icon className="w-5 h-5" />
      </div>
      {title}
    </h2>

    <div className="space-y-8 divide-y divide-border-default">{children}</div>
  </div>
);

interface SettingsRowProps {
  title: string;
  description: string;
  children: ReactNode;
}

const SettingsRow = ({ title, description, children }: SettingsRowProps) => (
  <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 pt-6 first:pt-0">
    <div className="flex-1">
      <h3 className="text-base font-medium tracking-wide text-text-primary">
        {title}
      </h3>
      <p className="mt-1.5 max-w-lg text-sm font-light leading-relaxed text-text-muted break-words">
        {description}
      </p>
    </div>
    <div className="shrink-0 flex items-center">{children}</div>
  </div>
);

interface ToggleProps {
  value: boolean;
  onChange: (next: boolean) => void;
}

const Toggle = ({ value, onChange }: ToggleProps) => (
  <button
    onClick={() => onChange(!value)}
    className={`relative inline-flex h-7 w-12 items-center rounded-full transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-accent-primary/50 focus:ring-offset-2 focus:ring-offset-bg-base ${
      value
        ? "bg-accent-primary shadow-[0_0_15px_rgba(var(--color-accent-primary-rgb),0.4)]"
        : "bg-bg-surface border border-border"
    }`}
  >
    <span
      className={`${
        value ? "translate-x-6 bg-text-inverse" : "translate-x-1 bg-bg-elevated"
      } inline-block h-5 w-5 transform rounded-full transition-transform duration-300`}
    />
  </button>
);

interface SelectProps {
  options: Array<number | string>;
  value: number | string;
  onChange: (value: number | string) => void;
}

interface WebSettings {
  autoPronounce: boolean;
  autoAddLookupToReview: boolean;
  activeWordbookWords?: string[];
  podcastSpeed: number;
  podcastKeymapMode?: "standard" | "vim";
  focusListeningQuickMarkEnabled?: boolean;
  unclearMarkAutoReplayCount?: number;
  focusListeningTranscriptRevealOnDemand?: boolean;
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

const Select = ({ options, value, onChange }: SelectProps) => (
  <div className="flex flex-wrap items-center gap-2 bg-bg-elevated rounded-xl p-1.5 border border-border">
    {options.map((opt) => (
      <button
        key={opt}
        onClick={() => onChange(opt)}
        className={`px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider rounded-lg transition-all active:scale-95 ${
          value === opt
            ? "bg-accent-primary text-text-inverse shadow-lg shadow-accent-primary/20 scale-105"
            : "text-text-muted hover:bg-bg-base hover:text-text-primary"
        }`}
      >
        {typeof opt === "number" ? `${opt}x` : opt}
      </button>
    ))}
  </div>
);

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
  const [selectedWordbookId, setSelectedWordbookId] = useState<number | null>(
    null,
  );
  const [newWordbookName, setNewWordbookName] = useState("");
  const [wordbookMessage, setWordbookMessage] = useState("");
  const [wordbookBusy, setWordbookBusy] = useState(false);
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

    if (items.length === 0) {
      setSelectedWordbookId(null);
    } else {
      const hasCurrent = items.some((item) => item.id === selectedWordbookId);
      if (!hasCurrent) {
        setSelectedWordbookId(items[0].id);
      }
    }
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

  const handleCreateWordbook = async () => {
    const name = newWordbookName.trim();
    if (!name) {
      setWordbookMessage("Please enter a wordbook name.");
      return;
    }

    setWordbookBusy(true);
    try {
      const created = await createWordbook(name);
      await refreshWordbooks();
      setSelectedWordbookId(created.item.id);
      setNewWordbookName("");
      setWordbookMessage(`Wordbook \"${created.item.name}\" created.`);
    } catch (error) {
      console.error("Failed to create wordbook:", error);
      setWordbookMessage(
        error instanceof Error ? error.message : "Create failed.",
      );
    } finally {
      setWordbookBusy(false);
    }
  };

  const handleImportWordbookFile = async (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    if (!selectedWordbookId) {
      setWordbookMessage("Please create or select a wordbook first.");
      event.currentTarget.value = "";
      return;
    }

    const file = event.target.files?.[0];
    event.currentTarget.value = "";
    if (!file) {
      return;
    }

    setWordbookBusy(true);
    try {
      const result = await importWordsToWordbook(selectedWordbookId, file);
      await refreshWordbooks();
      await syncActiveWordsToGlobal();
      setWordbookMessage(
        `Imported ${result.imported_count} new words. Total ${result.total_count}.`,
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

  const handleToggleWordbookActive = async (bookId: number, next: boolean) => {
    const currentActive = wordbooks
      .filter((book) => book.is_active)
      .map((book) => book.id);
    const nextActive = next
      ? Array.from(new Set([...currentActive, bookId]))
      : currentActive.filter((id) => id !== bookId);

    setWordbookBusy(true);
    try {
      await setActiveWordbooks(nextActive);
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

  const handleDeleteWordbook = async (bookId: number) => {
    setWordbookBusy(true);
    try {
      await deleteWordbook(bookId);
      await refreshWordbooks();
      await syncActiveWordsToGlobal();
      setWordbookMessage("Wordbook deleted.");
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

        <div className="relative z-10 mx-auto max-w-3xl p-6 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:p-12 md:pb-12">
          {/* Header */}
          <header className="mb-12 flex items-center gap-6">
            <button
              onClick={() => navigateBackOr(navigate)}
              className="w-12 h-12 rounded-full flex items-center justify-center bg-bg-surface border border-border text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-all group"
            >
              <ChevronLeft className="w-5 h-5 group-hover:-translate-x-0.5 transition-transform" />
            </button>
            <div>
              <h1 className="flex items-center gap-4 text-4xl font-serif font-bold tracking-tight text-text-primary md:text-5xl">
                System Settings
              </h1>
              <div className="flex items-center gap-3 mt-3">
                <div className="h-px w-8 bg-accent-primary/50" />
                <p className="text-xs text-accent-primary font-mono uppercase tracking-widest">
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
              >
                <Toggle
                  value={settings.autoPronounce}
                  onChange={(val) => updateSetting("autoPronounce", val)}
                />
              </SettingsRow>
              <SettingsRow
                title="Auto Add Lookup to Review"
                description="When you click query words/phrases in Reading, automatically add them to the review queue by sentence context."
              >
                <Toggle
                  value={settings.autoAddLookupToReview}
                  onChange={(val) =>
                    updateSetting("autoAddLookupToReview", val)
                  }
                />
              </SettingsRow>

              <SettingsRow
                title="Shared Wordbooks"
                description="Manage reusable wordbooks for all learning modes. Import txt/csv files and choose active books."
              >
                <div className="w-full max-w-xl space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={newWordbookName}
                      onChange={(e) => setNewWordbookName(e.target.value)}
                      placeholder="New wordbook name"
                      className="h-9 min-w-52 rounded-lg border border-border bg-bg-elevated px-3 text-sm text-text-primary focus:outline-none focus:border-accent-primary"
                    />
                    <button
                      onClick={() => {
                        void handleCreateWordbook();
                      }}
                      disabled={wordbookBusy}
                      className="inline-flex items-center gap-2 rounded-lg border border-accent-primary/40 bg-accent-primary/20 px-3 py-2 text-xs font-semibold text-accent-primary transition-colors hover:bg-accent-primary/30"
                    >
                      {wordbookBusy ? "Working..." : "Create"}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedWordbookId ?? ""}
                      onChange={(e) =>
                        setSelectedWordbookId(
                          e.target.value ? Number(e.target.value) : null,
                        )
                      }
                      className="h-9 min-w-52 rounded-lg border border-border bg-bg-elevated px-3 text-sm text-text-primary focus:outline-none focus:border-accent-primary"
                    >
                      <option value="">Select wordbook</option>
                      {wordbooks.map((book) => (
                        <option key={book.id} value={book.id}>
                          {book.name} ({book.word_count})
                        </option>
                      ))}
                    </select>
                    <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-bg-surface px-3 py-2 text-xs font-semibold text-text-primary transition-colors hover:bg-bg-elevated">
                      <FileUp className="h-3.5 w-3.5" />
                      Import txt/csv
                      <input
                        type="file"
                        accept=".txt,.csv,text/plain,text/csv"
                        onChange={handleImportWordbookFile}
                        disabled={wordbookBusy}
                        className="hidden"
                      />
                    </label>
                  </div>

                  <div className="max-h-48 overflow-auto rounded-lg border border-border bg-bg-elevated/40 p-2">
                    {wordbooks.length === 0 ? (
                      <div className="text-xs text-text-muted px-2 py-1">
                        No wordbooks yet.
                      </div>
                    ) : (
                      wordbooks.map((book) => (
                        <div
                          key={book.id}
                          className="flex items-center justify-between gap-2 rounded px-2 py-1.5 hover:bg-bg-surface"
                        >
                          <div className="min-w-0">
                            <div className="text-sm text-text-primary truncate">
                              {book.name}
                            </div>
                            <div className="text-[11px] text-text-muted">
                              {book.word_count} words
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <Toggle
                              value={book.is_active}
                              onChange={(next) => {
                                void handleToggleWordbookActive(book.id, next);
                              }}
                            />
                            <button
                              onClick={() => {
                                void handleDeleteWordbook(book.id);
                              }}
                              disabled={wordbookBusy}
                              className="rounded border border-border px-2 py-1 text-[11px] text-text-muted hover:text-text-primary hover:bg-bg-surface"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      ))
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
                    <div className="flex items-center gap-2 rounded-xl border border-border-default bg-bg-base p-1.5">
                      <button
                        onClick={() =>
                          updateSetting("transcriptionRemoteProvider", "custom")
                        }
                        className={`px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider rounded-lg transition-all active:scale-95 ${
                          settings.transcriptionRemoteProvider === "custom"
                            ? "bg-accent-primary text-text-inverse shadow-lg shadow-accent-primary/20 scale-105"
                            : "text-text-muted hover:text-text-primary hover:bg-bg-surface"
                        }`}
                      >
                        Custom Server
                      </button>
                      <button
                        onClick={() =>
                          updateSetting(
                            "transcriptionRemoteProvider",
                            "aliyun_official",
                          )
                        }
                        className={`px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider rounded-lg transition-all active:scale-95 ${
                          settings.transcriptionRemoteProvider ===
                          "aliyun_official"
                            ? "bg-accent-primary text-text-inverse shadow-lg shadow-accent-primary/20 scale-105"
                            : "text-text-muted hover:text-text-primary hover:bg-bg-surface"
                        }`}
                      >
                        Aliyun Official
                      </button>
                      <button
                        onClick={() =>
                          updateSetting(
                            "transcriptionRemoteProvider",
                            "faster_whisper",
                          )
                        }
                        className={`px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider rounded-lg transition-all active:scale-95 ${
                          settings.transcriptionRemoteProvider ===
                          "faster_whisper"
                            ? "bg-accent-primary text-text-inverse shadow-lg shadow-accent-primary/20 scale-105"
                            : "text-text-muted hover:text-text-primary hover:bg-bg-surface"
                        }`}
                      >
                        Faster Whisper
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
                        className="bg-bg-elevated border border-border rounded-lg px-4 py-2 text-sm text-text-primary focus:outline-none focus:border-accent-primary w-full max-w-xs font-mono"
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
                        className="bg-bg-elevated border border-border rounded-lg px-4 py-2 text-sm text-text-primary focus:outline-none focus:border-accent-primary w-full max-w-xs font-mono"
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
                        className="bg-bg-elevated border border-border rounded-lg px-4 py-2 text-sm text-text-primary focus:outline-none focus:border-accent-primary w-full max-w-xs font-mono"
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
    </div>
  );
};

export default SettingsPage;
