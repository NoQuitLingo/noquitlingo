import { useCallback, useState } from "react";
import type { ReactElement } from "react";
import { Card, Button } from "../../ui";
import { Loader2, CheckCircle2, XCircle, RefreshCw } from "lucide-react";
import { useAUI } from "../AUIContext";
import { authFetch } from "../../../api/auth";
import { useI18n } from "@noquitlingo/i18n/react";

type DemoStatus =
  "processing" | "waiting_input" | "success" | "cancelled" | "error";

type DemoVariant = "primary" | "danger";

interface InteractiveOption {
  label: string;
  action: string;
  variant?: DemoVariant | "destructive";
}

interface InteractiveDemoProps {
  status?: DemoStatus;
  message?: string;
  sessionId?: string;
  options?: InteractiveOption[];
}

interface StatusConfig {
  icon: ReactElement;
  color: string;
}

/**
 * InteractiveDemo Component
 *
 * Demonstrates AUI Human-in-the-Loop interaction.
 * Renders a status message and option buttons.
 * Uses WebSocket via AUI Context when available, falls back to HTTP POST.
 *
 * Props:
 * - status: 'processing' | 'waiting_input' | 'success' | 'cancelled' | 'error'
 * - message: Display text
 * - sessionId: Required for correlation
 * - options: Array of { label, action, variant }
 */
const InteractiveDemo = ({
  status = "processing",
  message,
  sessionId,
  options = [],
}: InteractiveDemoProps) => {
  const { t } = useI18n();
  const [submitting, setSubmitting] = useState(false);
  const { transport, isConnected, send } = useAUI();

  // Status config map
  const config: Record<DemoStatus, StatusConfig> = {
    processing: {
      icon: (
        <Loader2 className="w-8 h-8 text-category-sentenceStudy-fg animate-spin" />
      ),
      color: "border-status-info-fg/30 bg-status-info-fg/10",
    },
    waiting_input: {
      icon: <RefreshCw className="w-8 h-8 text-status-warning-fg" />,
      color: "border-status-warning-fg/30 bg-status-warning-fg/10",
    },
    success: {
      icon: <CheckCircle2 className="w-8 h-8 text-status-success-fg" />,
      color: "border-status-success-fg/30 bg-status-success-fg/10",
    },
    cancelled: {
      icon: <XCircle className="w-8 h-8 text-text-muted" />,
      color: "border-border bg-surface-raised/60",
    },
    error: {
      icon: <XCircle className="w-8 h-8 text-status-error-fg" />,
      color: "border-status-error-fg/30 bg-status-error-fg/10",
    },
  };

  const currentConfig = config[status];

  const handleAction = useCallback(
    async (action: string) => {
      if (!sessionId) {
        return;
      }

      setSubmitting(true);
      try {
        // Try WebSocket first if available
        if (
          (transport === "websocket" || transport === "ws") &&
          isConnected &&
          send
        ) {
          const sent = send({
            type: "input",
            session_id: sessionId,
            action: action,
            payload: { timestamp: Date.now() },
          });
          if (sent) {
            setSubmitting(false);
            return;
          }
          // Fall through to HTTP if WebSocket send failed
        }

        // Fallback: Send via HTTP POST
        const response = await authFetch("/api/aui/input", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: sessionId,
            action: action,
            payload: { timestamp: Date.now() },
          }),
        });

        if (!response.ok) {
          throw new Error(`Input submission failed: ${response.statusText}`);
        }
        // Success - The agent stream will update the UI state shortly
      } catch {
        // Silently handle errors
      } finally {
        setSubmitting(false);
      }
    },
    [isConnected, send, sessionId, transport],
  );

  return (
    <Card
      className={`w-full max-w-md mx-auto transition-all duration-300 ${currentConfig.color}`}
    >
      <div className="pt-6 flex flex-col items-center text-center gap-4">
        <div className="p-3 bg-surface-raised dark:bg-surface-canvas rounded-full shadow-sm">
          {currentConfig.icon}
        </div>

        <div className="space-y-2">
          <p className="font-medium text-lg">
            {message ?? t("aui:components.interactive.initializing")}
          </p>
          {status === "processing" && (
            <p className="text-xs text-text-muted animate-pulse">
              {t("aui:components.interactive.waitingAgent")}
            </p>
          )}
        </div>

        {/* Action Buttons */}
        {options.length > 0 && (
          <div className="flex gap-3 mt-4 w-full justify-center">
            {options.map((opt) => (
              <Button
                key={opt.action}
                variant={
                  opt.variant === "destructive"
                    ? "danger"
                    : opt.variant || "primary"
                }
                onClick={() => handleAction(opt.action)}
                isLoading={submitting}
                className="min-w-[100px]"
              >
                {opt.action === "confirm"
                  ? t("aui:stream.interrupt.confirm")
                  : opt.action === "cancel"
                    ? t("aui:stream.interrupt.cancel")
                    : opt.label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
};

export default InteractiveDemo;
