import { useEffect, useState, type ComponentType } from "react";
import { useNavigate } from "react-router-dom";
import { Card } from "../components/ui";
import {
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useCacheAdmission, useUsageCapabilities } from "@lumoralingo/shared";
import { authService } from "@lumoralingo/api";
import { getWebClientCache } from "../lib/webClientCache";

import { apiGet } from "../api/auth";
import { navigateBackOr } from "../utils/navigation";
import { resolveWebActionFailure } from "../utils/actionFailureReporting";
import { BackChevronIcon } from "../components/ui/DirectionalIcons";

import TTSPanel from "../components/VoiceLab/TTSPanel";
import InteractiveTTSPanel from "../components/VoiceLab/InteractiveTTSPanel";
import STTPanel from "../components/VoiceLab/STTPanel";
import LivePanel from "../components/VoiceLab/LivePanel";
import DeepgramStreamingTTS from "../components/VoiceLab/DeepgramStreamingTTS";
import DeepgramVoiceAgent from "../components/VoiceLab/DeepgramVoiceAgent";
import DeepgramUnified from "../components/VoiceLab/DeepgramUnified";
import ConversationLoop from "../components/VoiceLab/ConversationLoop";
import ElevenLabsLive from "../components/VoiceLab/ElevenLabsLive";
import ElevenLabsVoiceAgent from "../components/VoiceLab/ElevenLabsVoiceAgent";
import {
  Mic,
  Volume2,
  Radio,
  Server,
  Beaker,
  Cloud,
  Zap,
  Globe,
  Bot,
  TestTube2,
  RefreshCw,
  Info,
} from "lucide-react";

type VoiceLabTab = "loop" | "google" | "deepgram" | "elevenlabs" | "dashscope";
type DeepgramSubTab = "live" | "agent" | "tools";
type VoiceServiceId = Exclude<VoiceLabTab, "loop">;

type VoiceLabConfig = Record<string, unknown>;

const VOICE_SERVICE_LABELS: Record<VoiceServiceId, MessageKey> = {
  google: "voice:lab.providers.google",
  deepgram: "voice:lab.providers.deepgram",
  elevenlabs: "voice:lab.providers.elevenlabs",
  dashscope: "voice:lab.providers.dashscope",
};
const VOICE_SERVICE_IDS = Object.keys(VOICE_SERVICE_LABELS) as VoiceServiceId[];

interface TabButtonProps {
  id: VoiceLabTab;
  icon: ComponentType<{ size?: number; className?: string }>;
  label: string;
  activeTab: VoiceLabTab;
  setActiveTab: (tab: VoiceLabTab) => void;
}

interface SectionHeaderProps {
  title: string;
  icon: ComponentType<{ size?: number; className?: string }>;
}

const ConversationLoopPanel = ConversationLoop as unknown as ComponentType<
  Record<string, unknown>
>;
const TTSToolPanel = TTSPanel as unknown as ComponentType<
  Record<string, unknown>
>;
const STTToolPanel = STTPanel as unknown as ComponentType<
  Record<string, unknown>
>;
const LiveToolPanel = LivePanel as unknown as ComponentType<
  Record<string, unknown>
>;

const TabButton = ({
  id,
  icon: Icon,
  label,
  activeTab,
  setActiveTab,
}: TabButtonProps) => (
  <button
    type="button"
    role="tab"
    aria-selected={activeTab === id}
    onClick={() => setActiveTab(id)}
    className={`flex items-center gap-2 px-6 py-3 font-mono font-bold uppercase transition-all whitespace-nowrap ${
      activeTab === id
        ? "text-action-primary-bg border-b-2 border-action-primary-bg bg-action-primary-bg/5"
        : "text-text-muted hover:text-text-primary"
    }`}
  >
    <Icon size={18} />
    {label}
  </button>
);

const SectionHeader = ({ title, icon: Icon }: SectionHeaderProps) => (
  <div className="flex items-center gap-2 mb-4 mt-8 border-b border-border pb-2">
    <Icon size={20} className="text-action-primary-bg" />
    <h2 className="text-xl font-serif font-bold text-text-primary">{title}</h2>
  </div>
);

// Main Component
const VoiceLab = () => {
  const { formatMessage, t } = useI18n();
  const navigate = useNavigate();
  const usage = useUsageCapabilities();
  const admission = useCacheAdmission(getWebClientCache());
  const hosted =
    usage.status !== "unmanaged" &&
    usage.snapshot?.enforcement !== "self_hosted";
  const [activeTab, setActiveTab] = useState<VoiceLabTab>("loop");
  const [deepgramSubTab, setDeepgramSubTab] = useState<DeepgramSubTab>("live");
  const [configResult, setConfig] = useState<{
    owner: typeof admission;
    value: VoiceLabConfig;
  } | null>(null);
  const config = configResult?.owner === admission ? configResult.value : null;
  const [loading, setLoading] = useState(true);
  const [configError, setConfigError] = useState<MessageDescriptor | null>(
    null,
  );
  const [configReloadVersion, setConfigReloadVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const current = () =>
      !cancelled &&
      runtimeCurrent() &&
      getWebClientCache().getAdmission() === admission;
    setLoading(true);
    setConfigError(null);
    apiGet("/api/voice-lab/config")
      .then((data: VoiceLabConfig) => {
        if (!current()) return;
        setConfig({ owner: admission, value: data });
      })
      .catch((error: unknown) => {
        if (!current()) return;
        setConfigError(
          resolveWebActionFailure(
            error,
            {
              titleDescriptor: describeMessage(
                "voice:lab.errors.toolsUnavailableTitle",
              ),
              messageDescriptor: describeMessage(
                "voice:lab.errors.toolsUnavailableMessage",
              ),
            },
            { operation: "voice_lab.config.load" },
          ).messageDescriptor,
        );
      })
      .finally(() => {
        if (current()) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [admission, configReloadVersion]);

  return (
    <div className="relative h-safe-viewport overflow-y-auto overscroll-y-contain bg-surface-canvas p-6 pb-24 font-sans text-text-primary md:p-8 md:ps-72">
      {/* Background Ambience */}
      <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
      <div className="fixed inset-0 opacity-30 pointer-events-none">
        <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
      </div>
      <div
        className="fixed inset-0 opacity-[0.02] pointer-events-none"
        style={{
          backgroundImage: `linear-gradient(color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px)`,
          backgroundSize: "80px 80px",
        }}
      />

      <div className="max-w-6xl mx-auto space-y-8 relative z-10">
        {configError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-status-warning-border bg-status-warning-bg px-4 py-3 text-sm text-status-warning-fg"
          >
            <span>{formatMessage(configError)}</span>
            <button
              type="button"
              className="font-semibold underline underline-offset-2"
              onClick={() => setConfigReloadVersion((version) => version + 1)}
            >
              {t("voice:lab.retry")}
            </button>
          </div>
        ) : null}
        {/* Header */}
        <div className="flex justify-between items-start">
          <div>
            <div className="flex items-center gap-3 mb-2">
              <button
                type="button"
                aria-label={t("voice:lab.back")}
                onClick={() => navigateBackOr(navigate)}
                className="text-text-muted hover:text-text-primary transition-colors p-2 rounded-full hover:bg-surface-cardHover"
              >
                <BackChevronIcon className="w-5 h-5" />
              </button>
              <div className="rounded-lg border border-action-primary-bg/25 bg-action-primary-bg p-2">
                <Beaker className="text-text-inverse w-6 h-6" />
              </div>
              <h1 className="text-3xl font-serif font-bold tracking-tight text-text-primary">
                {t("voice:lab.title")}
              </h1>
            </div>
            <p className="max-w-2xl ps-14 text-sm font-mono text-text-muted">
              {t("voice:lab.descriptionWeb")}
            </p>
          </div>
        </div>

        {/* Tabs */}
        {!hosted && (
          <div
            role="tablist"
            aria-label={t("voice:lab.servicesA11y")}
            className="flex border-b border-border mb-6 overflow-x-auto no-scrollbar gap-1"
          >
            <TabButton
              id="loop"
              icon={RefreshCw}
              label={t("voice:lab.tabs.conversationFlow")}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
            />
            <TabButton
              id="google"
              icon={Globe}
              label={t("voice:lab.tabs.google")}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
            />
            <TabButton
              id="deepgram"
              icon={Zap}
              label={t("voice:lab.tabs.deepgram")}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
            />
            <TabButton
              id="elevenlabs"
              icon={Volume2}
              label={t("voice:lab.tabs.elevenlabs")}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
            />
            <TabButton
              id="dashscope"
              icon={Cloud}
              label={t("voice:lab.tabs.dashscope")}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
            />
          </div>
        )}
        {/* Content Area */}
        <div className="min-h-[400px] bg-surface-card/90 backdrop-blur-xl border border-border rounded-2xl p-6 shadow-2xl">
          {loading ? (
            <div
              role="status"
              aria-live="polite"
              className="text-center py-20 text-text-muted font-mono animate-pulse"
            >
              {t("voice:lab.loadingServices")}
            </div>
          ) : hosted ? (
            <div className="space-y-12">
              <p className="text-text-secondary">{t("settings:usage.title")}</p>
              {usage.isEnabled("paid_speech") && <TTSToolPanel />}
              {usage.isEnabled("interactive_speech") && <InteractiveTTSPanel />}
              {usage.isEnabled("realtime_conversation") && (
                <LiveToolPanel config={config} fixedProvider="google" />
              )}
              {![
                "paid_speech",
                "interactive_speech",
                "realtime_conversation",
              ].some((feature) =>
                usage.isEnabled(
                  feature as
                    | "paid_speech"
                    | "interactive_speech"
                    | "realtime_conversation",
                ),
              ) && <p>{t("settings:usage.notOffered")}</p>}
            </div>
          ) : (
            <div className="space-y-12">
              {/* CONVERSATION LOOP VIEW */}
              {activeTab === "loop" && (
                <div className="space-y-12">
                  <ConversationLoopPanel config={config} />
                  <section>
                    <SectionHeader
                      title={t("voice:lab.sections.interactiveSpeech")}
                      icon={Radio}
                    />
                    <InteractiveTTSPanel />
                  </section>
                  <section>
                    <SectionHeader
                      title={t("voice:lab.sections.generateSpeech")}
                      icon={Volume2}
                    />
                    <TTSToolPanel />
                  </section>
                </div>
              )}

              {/* GOOGLE VIEW */}
              {activeTab === "google" && (
                <div className="space-y-12 animate-in fade-in slide-in-from-bottom-4 duration-500">
                  <section>
                    <SectionHeader
                      title={t("voice:lab.sections.transcribeRecordedSpeech")}
                      icon={Mic}
                    />
                    <STTToolPanel config={config} fixedProvider="google" />
                  </section>

                  <section>
                    <SectionHeader
                      title={t("voice:lab.sections.liveConversation")}
                      icon={Radio}
                    />
                    <LiveToolPanel config={config} fixedProvider="google" />
                  </section>
                </div>
              )}

              {/* Deepgram Content */}
              {activeTab === "deepgram" && (
                <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
                  {/* Sub-tabs for Deepgram */}
                  <div className="flex justify-center space-x-2 mb-6 bg-surface-raised p-1 rounded-xl w-fit mx-auto border border-border">
                    {(["live", "agent", "tools"] as const).map((sub) => (
                      <button
                        key={sub}
                        onClick={() => setDeepgramSubTab(sub)}
                        className={`px-4 py-2 text-xs font-bold uppercase tracking-wider rounded-lg transition-all duration-300 ${
                          deepgramSubTab === sub
                            ? "bg-action-primary-bg text-text-inverse shadow-lg"
                            : "text-text-secondary hover:text-text-primary hover:bg-surface-cardHover"
                        }`}
                      >
                        {t(
                          sub === "live"
                            ? "voice:lab.deepgramTabs.live"
                            : sub === "agent"
                              ? "voice:lab.deepgramTabs.agent"
                              : "voice:lab.deepgramTabs.tools",
                        )}
                      </button>
                    ))}
                  </div>

                  {deepgramSubTab === "live" && (
                    <>
                      <SectionHeader
                        title={t("voice:lab.sections.realtimeTranscription")}
                        icon={Mic}
                      />
                      <DeepgramUnified />
                    </>
                  )}

                  {deepgramSubTab === "agent" && (
                    <>
                      <SectionHeader
                        title={t("voice:lab.sections.liveVoiceConversation")}
                        icon={Bot}
                      />
                      <div className="p-6 border border-border rounded-xl bg-surface-raised">
                        <DeepgramVoiceAgent />
                      </div>
                    </>
                  )}

                  {deepgramSubTab === "tools" && (
                    <>
                      <SectionHeader
                        title={t("voice:lab.sections.additionalTools")}
                        icon={TestTube2}
                      />
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <div className="space-y-6">
                          <div className="p-6 border border-border rounded-xl bg-surface-raised">
                            <h3 className="text-xs font-bold uppercase tracking-widest text-action-primary-bg mb-4 border-b border-border/60 pb-2">
                              {t("voice:lab.sections.transcribeRecording")}
                            </h3>
                            <STTToolPanel fixedProvider="deepgram" />
                          </div>
                        </div>

                        <div className="space-y-6">
                          <div className="p-6 border border-border rounded-xl bg-surface-raised">
                            <h3 className="text-xs font-bold uppercase tracking-widest text-action-primary-bg mb-4 border-b border-border/60 pb-2">
                              {t("voice:lab.sections.streamingSpeech")}
                            </h3>
                            <DeepgramStreamingTTS />
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* ELEVENLABS VIEW */}
              {activeTab === "elevenlabs" && (
                <div className="space-y-12 animate-in fade-in slide-in-from-bottom-4 duration-500">
                  <section>
                    <SectionHeader
                      title={t("voice:lab.sections.liveVoiceConversation")}
                      icon={Bot}
                    />
                    <div className="p-6 border border-border rounded-xl bg-surface-raised">
                      <ElevenLabsVoiceAgent />
                    </div>
                  </section>

                  <section>
                    <SectionHeader
                      title={t("voice:lab.sections.liveTranscription")}
                      icon={Mic}
                    />
                    <ElevenLabsLive />
                  </section>

                  <section>
                    <SectionHeader
                      title={t("voice:lab.sections.transcribeScribe")}
                      icon={TestTube2}
                    />
                    <STTToolPanel config={config} fixedProvider="elevenlabs" />
                  </section>
                </div>
              )}

              {/* DASHSCOPE VIEW */}
              {activeTab === "dashscope" && (
                <div className="space-y-12 animate-in fade-in slide-in-from-bottom-4 duration-500">
                  <section>
                    <SectionHeader
                      title={t("voice:lab.sections.transcribeQwen")}
                      icon={Mic}
                    />
                    <STTToolPanel config={config} fixedProvider="dashscope" />
                  </section>
                  <div className="p-4 border border-border rounded-xl bg-status-warning-fg/5 text-sm text-status-warning-fg flex items-center gap-2">
                    <Info size={16} />
                    <p>{t("voice:lab.qwenInfoWeb")}</p>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer / Debug Info */}
        <Card
          variant="outline"
          className="mt-12 opacity-50 border-border/60 bg-transparent"
        >
          <div className="flex items-center gap-2 text-xs font-mono text-text-muted">
            <Server size={14} />
            <span className="uppercase tracking-wider">
              {t("voice:lab.availableServices")}
            </span>
            {config &&
              VOICE_SERVICE_IDS.filter((serviceId) => serviceId in config).map(
                (serviceId) => (
                  <span
                    key={serviceId}
                    className="px-2 py-0.5 rounded bg-surface-raised text-text-secondary border border-border"
                  >
                    {t(VOICE_SERVICE_LABELS[serviceId])}
                  </span>
                ),
              )}
          </div>
        </Card>
      </div>
    </div>
  );
};

export default VoiceLab;
