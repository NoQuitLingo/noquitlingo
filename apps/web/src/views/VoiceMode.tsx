import { useNavigate } from "react-router-dom";
import { ChevronLeft, Mic } from "lucide-react";
import NegotiationInterface from "../components/voice/NegotiationInterface";
import { navigateBackOr } from "../utils/navigation";

const VoiceMode = () => {
  const navigate = useNavigate();

  return (
    <div className="relative flex h-safe-viewport flex-col overflow-hidden bg-bg-base text-text-primary">
      {/* Background Effects */}
      <div className="fixed inset-0 pointer-events-none">
        <div className="absolute top-[-20%] left-[-10%] w-[50%] h-[50%] bg-accent-primary/5 blur-[120px] rounded-full" />
        <div className="absolute bottom-[-20%] right-[-10%] w-[50%] h-[50%] bg-accent-secondary/5 blur-[120px] rounded-full" />
        <div className="absolute inset-0 bg-[url('/grid.svg')] opacity-[0.03]" />
      </div>

      {/* Header */}
      <header className="relative z-10 flex h-16 items-center border-b border-border-default bg-bg-base/90 px-6 backdrop-blur-xl">
        <button
          onClick={() => navigateBackOr(navigate)}
          className="flex items-center justify-center w-10 h-10 -ml-2 rounded-full text-text-muted hover:text-text-primary hover:bg-bg-surface transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
          aria-label="Back to dashboard"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-3 ml-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-accent-primary/25 bg-accent-primary">
            <Mic className="w-4 h-4 text-text-inverse" />
          </div>
          <h1 className="text-lg font-semibold tracking-tight text-text-primary">
            Voice Mode
          </h1>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-y-contain custom-scrollbar">
        <NegotiationInterface />
      </main>
    </div>
  );
};

export default VoiceMode;
