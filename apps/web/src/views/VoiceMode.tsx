import { useNavigate } from "react-router-dom";
import { Mic } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import { BackChevronIcon } from "../components/ui/DirectionalIcons";
import VoicePracticeInterface from "../components/voice/VoicePracticeInterface";
import { navigateBackOr } from "../utils/navigation";

/**
 * @deprecated Legacy Web voice-practice flow. Kept temporarily for direct-route
 * compatibility; do not add new navigation entries or features here.
 */
const VoiceMode = () => {
  const { t } = useI18n();
  const navigate = useNavigate();

  return (
    <div className="relative flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary">
      {/* Background Effects */}
      <div className="fixed inset-0 pointer-events-none">
        <div className="absolute top-[-20%] left-[-10%] w-[50%] h-[50%] bg-action-primary-bg/5 blur-[120px] rounded-full" />
        <div className="absolute bottom-[-20%] right-[-10%] w-[50%] h-[50%] bg-action-secondary-bg/5 blur-[120px] rounded-full" />
        <div className="absolute inset-0 bg-[url('/grid.svg')] opacity-[0.03]" />
      </div>

      {/* Header */}
      <header className="relative z-10 flex h-16 items-center border-b border-border-default bg-surface-canvas/90 px-6 backdrop-blur-xl">
        <button
          onClick={() => navigateBackOr(navigate)}
          className="flex items-center justify-center w-10 h-10 -ms-2 rounded-full text-text-muted hover:text-text-primary hover:bg-surface-cardHover transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
          aria-label={t("voice:legacyPractice.backToDashboard")}
        >
          <BackChevronIcon className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-3 ms-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-action-primary-bg/25 bg-action-primary-bg">
            <Mic className="w-4 h-4 text-text-inverse" />
          </div>
          <h1 className="text-lg font-semibold tracking-tight text-text-primary">
            {t("voice:practice.title")}
          </h1>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-y-contain custom-scrollbar">
        <VoicePracticeInterface />
      </main>
    </div>
  );
};

export default VoiceMode;
