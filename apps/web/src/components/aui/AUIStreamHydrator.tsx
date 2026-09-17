import React, { useState, useEffect, useRef, useCallback } from "react";
import { applyPatch, type Operation } from "fast-json-patch";
import {
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useAUITransport } from "../../hooks/useAUITransport";
import { AUIProvider } from "./AUIContext";
import { authFetch } from "../../api/auth";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";

const AUI_CONNECTION_ERROR = describeMessage("aui:stream.connectionError");

type JsonObject = Record<string, unknown>;

interface ComponentSpec {
  component: string;
  props: JsonObject;
  intention?: string;
  targetLevel?: number;
}

interface StreamMessage {
  id: string;
  role?: string;
  content: string;
  isStreaming: boolean;
  metadata?: {
    type?: string;
    title?: string;
    word?: string;
    [key: string]: string | number | boolean | undefined;
  };
}

interface ActivityState {
  id: string;
  name?: string;
  status?: string;
  progress?: number;
  current_step?: string;
  metadata?: JsonObject;
}

interface InterruptState {
  id: string;
  reason?: string;
  requiredAction?: string;
  payload?: InterruptPayload;
}

interface AUIEvent {
  type: string;
  ui: {
    component: string;
    props: JsonObject;
  };
  state: {
    component: string;
    props: JsonObject;
    intention?: string;
    target_level?: number;
  };
  intention?: string;
  target_level?: number;
  message_id: string;
  delta: string | JsonObject[];
  field_path: string;
  message: string;
  role: string;
  metadata: StreamMessage["metadata"];
  final_content: string;
  messages: StreamMessage[];
  activity_id: string;
  name: string;
  status: string;
  progress: number;
  current_step: string;
  interrupt_id: string;
  reason: string;
  required_action: string;
  payload: InterruptPayload;
  tool_call_id: string | number;
  tool_name: string;
  duration_ms: number;
  result: unknown;
  task_description: string;
  error_message: string;
  [key: string]: unknown;
}

interface AUIStreamHydratorProps {
  streamUrl: string;
  params?: Record<string, string | number | boolean | null | undefined>;
  onError?: (message: string) => void;
  onComplete?: () => void;
}

/**
 * AUIStreamHydrator - Handles streaming events and renders AUI components
 *
 * Uses WebSocket transport for bidirectional streaming.
 *
 * Compatible with AUI streaming events:
 * - RENDER_SNAPSHOT: Full component spec (backward compatible)
 * - TEXT_DELTA: Incremental text updates
 * - STATE_DELTA: JSON Patch state updates
 */
const AUIStreamHydrator = ({
  streamUrl,
  params = {}, // WebSocket params (words, level, etc.)
  onError,
  onComplete,
}: AUIStreamHydratorProps) => {
  const { formatMessage, t } = useI18n();
  const [componentSpec, setComponentSpec] = useState<ComponentSpec | null>(
    null,
  );

  const [error, setError] = useState<MessageDescriptor | null>(null);

  // New state for extended events
  const [messages, setMessages] = useState<StreamMessage[]>([]); // Array of text messages (for TEXT_MESSAGE lifecycle)
  const [activities, setActivities] = useState<Record<string, ActivityState>>(
    {},
  ); // Map: activity_id -> activity state
  const [toolCalls, setToolCalls] = useState<AUIEvent[]>([]); // Array of tool call events
  const [runState, setRunState] = useState<AUIEvent | null>(null); // Current run state
  const [interruptState, setInterruptState] = useState<InterruptState | null>(
    null,
  ); // Current interrupt state

  // Track messages ref for closure-safe access
  const messagesRef = useRef<StreamMessage[]>(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  /**
   * Process incoming AUI event (shared between SSE and WebSocket)
   */
  const handleEvent = useCallback(
    (auiEvent: AUIEvent) => {
      switch (auiEvent.type) {
        case "aui_stream_start":
          // Stream started
          break;

        case "aui_render_snapshot":
          setComponentSpec({
            component: auiEvent.ui.component,
            props: auiEvent.ui.props,
            intention: auiEvent.intention,
            targetLevel: auiEvent.target_level,
          });
          break;

        case "aui_state_snapshot":
          // Complete state snapshot - allows recovery/initialization
          setComponentSpec({
            component: auiEvent.state.component,
            props: auiEvent.state.props,
            intention: auiEvent.state.intention,
            targetLevel: auiEvent.state.target_level,
          });
          break;

        case "aui_text_delta":
          // Check if this delta belongs to a specific message (lifecycle)
          // Use functional setState to ensure we always work with latest state
          setMessages((prev) => {
            const messageIndex = prev.findIndex(
              (m) => m.id === auiEvent.message_id,
            );
            if (messageIndex >= 0) {
              // Update the tracked message
              return prev.map((msg) =>
                msg.id === auiEvent.message_id
                  ? { ...msg, content: msg.content + auiEvent.delta }
                  : msg,
              );
            }
            // Message not found - return unchanged
            return prev;
          });

          // If no message found, fall back to legacy component spec accumulation
          // Use ref for closure-safe check
          if (
            messagesRef.current.findIndex((m) => m.id === auiEvent.message_id) <
            0
          ) {
            // Legacy: Accumulate text deltas into component props
            setComponentSpec((prev) => {
              if (!prev) return prev;

              const newProps = structuredClone(prev.props);
              const path = auiEvent.field_path || "content";
              const pathParts = path.split(".");

              // Navigate to the nested property
              let current: JsonObject = newProps;
              for (let i = 0; i < pathParts.length - 1; i++) {
                const key = pathParts[i];
                const nextValue = current[key];
                if (
                  typeof nextValue !== "object" ||
                  nextValue === null ||
                  Array.isArray(nextValue)
                ) {
                  const nested: JsonObject = {};
                  current[key] = nested;
                  current = nested;
                } else {
                  current = nextValue as JsonObject;
                }
              }

              // Append the delta text
              const lastKey = pathParts[pathParts.length - 1];
              const currentText =
                typeof current[lastKey] === "string" ? current[lastKey] : "";
              const deltaText =
                typeof auiEvent.delta === "string" ? auiEvent.delta : "";
              current[lastKey] = currentText + deltaText;

              return {
                ...prev,
                props: newProps,
              };
            });
          }
          break;

        case "aui_state_delta":
          // Apply JSON Patch
          setComponentSpec((prev) => {
            if (!prev) {
              reportWebActionFailure(
                { code: "state_delta_without_component" },
                {
                  operation: "aui.stream.state_delta",
                  severity: "warning",
                },
              );
              return null;
            }

            // Deep clone to ensure we don't mutate current state
            const doc = {
              component: prev.component,
              props: structuredClone(prev.props),
              intention: prev.intention,
              target_level: prev.targetLevel,
            };

            try {
              const patches = Array.isArray(auiEvent.delta)
                ? (auiEvent.delta as unknown as Operation[])
                : [];
              const result = applyPatch(doc, patches);
              const newDoc = result.newDocument || doc;

              return {
                component: newDoc.component,
                props: newDoc.props,
                intention: newDoc.intention,
                targetLevel: newDoc.target_level,
              };
            } catch (error) {
              reportWebActionFailure(error, {
                operation: "aui.stream.state_patch",
              });
              return prev;
            }
          });
          break;

        case "aui_stream_end":
          break;

        case "aui_error":
          reportWebActionFailure(auiEvent, {
            operation: "aui.stream.event",
          });
          setError(AUI_CONNECTION_ERROR);
          onError?.(formatMessage(AUI_CONNECTION_ERROR));
          break;

        // TEXT_MESSAGE Lifecycle Events
        case "aui_text_message_start":
          setMessages((prev) => [
            ...prev,
            {
              id: auiEvent.message_id,
              role: auiEvent.role,
              content: "",
              isStreaming: true,
              metadata: auiEvent.metadata || {},
            },
          ]);
          break;

        case "aui_text_message_end":
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === auiEvent.message_id
                ? {
                    ...msg,
                    isStreaming: false,
                    content: auiEvent.final_content || msg.content,
                  }
                : msg,
            ),
          );
          break;

        case "aui_messages_snapshot":
          setMessages(auiEvent.messages);
          break;

        // Activity Progress Events
        case "aui_activity_snapshot":
          setActivities((prev) => ({
            ...prev,
            [auiEvent.activity_id]: {
              id: auiEvent.activity_id,
              name: auiEvent.name,
              status: auiEvent.status,
              progress: auiEvent.progress,
              current_step: auiEvent.current_step,
              metadata: auiEvent.metadata,
            },
          }));
          break;

        case "aui_activity_delta":
          setActivities((prev) => {
            const activity = prev[auiEvent.activity_id];
            if (!activity) {
              reportWebActionFailure(
                { code: "activity_delta_without_snapshot" },
                {
                  operation: "aui.stream.activity_delta",
                  severity: "warning",
                },
              );
              return prev;
            }

            try {
              // Apply JSON Patch to activity
              const activityDoc = structuredClone(activity);
              const patches = Array.isArray(auiEvent.delta)
                ? (auiEvent.delta as unknown as Operation[])
                : [];
              const result = applyPatch(activityDoc, patches);
              const newActivity = result.newDocument || activityDoc;

              return {
                ...prev,
                [auiEvent.activity_id]: newActivity,
              };
            } catch (error) {
              reportWebActionFailure(error, {
                operation: "aui.stream.activity_patch",
              });
              return prev;
            }
          });
          break;

        // Tool Call Events
        case "aui_tool_call_start":
        case "aui_tool_call_args":
        case "aui_tool_call_end":
        case "aui_tool_call_result":
          setToolCalls((prev) => [...prev, auiEvent]);
          break;

        // Run Lifecycle Events
        case "aui_run_started":
        case "aui_run_finished":
          setRunState(auiEvent);
          break;

        case "aui_run_error":
          reportWebActionFailure(auiEvent, {
            operation: "aui.run",
          });
          setRunState(auiEvent);
          break;

        // Interrupt Event (HITL)
        case "aui_interrupt":
          setInterruptState({
            id: auiEvent.interrupt_id,
            reason: auiEvent.reason,
            requiredAction: auiEvent.required_action,
            payload: auiEvent.payload,
          });
          break;

        default:
          reportWebActionFailure(
            { code: "unknown_event_type" },
            { operation: "aui.stream.event", severity: "warning" },
          );
      }
    },
    [formatMessage, onError],
  );

  // Use the transport hook
  const { connect, disconnect, send, isConnected } = useAUITransport({
    url: streamUrl,
    params,
    onMessage: (data: unknown) => handleEvent(data as AUIEvent),
    onError: (transportError) => {
      reportWebActionFailure(
        { code: "aui_transport_error", message: transportError },
        { operation: "aui.transport.connect" },
      );
      setError(AUI_CONNECTION_ERROR);
      onError?.(formatMessage(AUI_CONNECTION_ERROR));
    },
    onComplete: () => {
      if (onComplete) onComplete();
    },
  });

  // Connect when streamUrl or transport changes
  // NOTE: connect/disconnect are STABLE functions (no deps) so we don't include them
  useEffect(() => {
    if (!streamUrl) return;

    setError(null);

    // Reset state for new stream
    setComponentSpec(null);
    setMessages([]);
    setActivities({});
    setToolCalls([]);
    setRunState(null);
    setInterruptState(null);

    connect();

    return () => {
      disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamUrl]);

  const retryConnection = useCallback(() => {
    setError(null);
    disconnect();
    connect();
  }, [connect, disconnect]);

  // Handle interrupt action with WebSocket support
  const handleInterruptAction = useCallback(
    async (action: { action: string; label?: string }) => {
      if (isConnected) {
        // Send via WebSocket for low-latency HITL
        // Use session_id from payload (this is what backend waits for)
        const sessionId =
          interruptState?.payload?.session_id || interruptState?.id;
        send({
          type: "input",
          session_id: sessionId,
          action: action.action,
          payload: { label: action.label },
        });
        return true;
      }
      // Fallback to POST (handled in InterruptBanner)
      return false;
    },
    [isConnected, send, interruptState],
  );

  // Generic action handler for child components
  const handleComponentAction = useCallback(
    (action: string, payload?: JsonObject) => {
      if (isConnected && send) {
        // WebSocket path - send directly
        send({
          type: "input",
          action: action,
          payload: payload,
        });
      }
      // SSE mode: action is handled locally by the component (no backend call)
      // This aligns with AUI philosophy - single transport channel
    },
    [isConnected, send],
  );

  if (error) {
    return (
      <section
        role="alert"
        className="rounded-lg border border-status-error-fg/50 bg-status-error-fg/10 p-4 text-status-error-fg"
      >
        <h2 className="font-semibold">{t("aui:stream.paused")}</h2>
        <p className="mt-1 text-sm">{formatMessage(error)}</p>
        <button
          type="button"
          onClick={retryConnection}
          className="mt-3 rounded-lg border border-status-error-fg/40 px-3 py-2 text-sm font-semibold transition-colors hover:bg-status-error-fg/10"
        >
          {t("aui:stream.retry")}
        </button>
      </section>
    );
  }

  // Check if we have any extended events to display
  const hasExtendedEvents =
    messages.length > 0 ||
    Object.keys(activities).length > 0 ||
    toolCalls.length > 0 ||
    runState ||
    interruptState;

  if (!componentSpec && !hasExtendedEvents) {
    return (
      <div className="flex items-center justify-center p-8">
        <div className="animate-pulse text-text-muted font-mono text-sm">
          {t("aui:stream.connecting")}
        </div>
      </div>
    );
  }

  // Context value for child components
  const auiContextValue = {
    transport: "websocket" as const,
    isConnected,
    send,
  };

  // Dynamic component rendering (lazy load from registry)
  return (
    <AUIProvider value={auiContextValue}>
      <div className="aui-stream-container">
        {/* Render the component dynamically (if exists) */}
        {componentSpec && (
          <DynamicComponentRenderer
            component={componentSpec.component}
            props={componentSpec.props}
            onAction={handleComponentAction}
            onStatusChange={(id, status) =>
              handleComponentAction("status_changed", { id, status })
            }
          />
        )}

        {/* Text Messages (Multiple concurrent streams) */}
        {messages.length > 0 && (
          <div className="mt-4">
            <MessageList messages={messages} />
          </div>
        )}

        {/* Activities */}
        {Object.keys(activities).length > 0 && (
          <div className="mt-4 space-y-3">
            {Object.entries(activities).map(([id, activity]) => (
              <ActivityProgressBar key={id} activity={activity} />
            ))}
          </div>
        )}

        {/* Render tool calls if any */}
        {toolCalls.length > 0 && (
          <div className="mt-4">
            <ToolCallTimeline toolCalls={toolCalls} />
          </div>
        )}

        {/* Render run state if exists */}
        {runState && (
          <div className="mt-4">
            <RunStatusBadge runState={runState} />
          </div>
        )}

        {/* Render interrupt banner if exists */}
        {interruptState && (
          <div className="mt-4">
            <InterruptBanner
              interrupt={interruptState}
              onAction={handleInterruptAction}
              useWebSocket={isConnected}
            />
          </div>
        )}
      </div>
    </AUIProvider>
  );
};

// Simple UI Components for extended events

interface MessageListProps {
  messages: StreamMessage[];
}

interface ActivityProgressBarProps {
  activity: ActivityState;
}

interface ToolCallTimelineProps {
  toolCalls: AUIEvent[];
}

interface RunStatusBadgeProps {
  runState: AUIEvent;
}

interface InterruptOption {
  action: string;
  label: string;
}

interface InterruptPayload {
  session_id?: string;
  options?: InterruptOption[];
  plan_type?: string;
  duration_days?: number;
  daily_commitment_minutes?: number;
  focus_areas?: Array<{
    priority?: string;
    skill?: string;
    estimated_sessions?: number;
  }>;
  expected_improvement?: string;
}

interface InterruptBannerProps {
  interrupt: InterruptState;
  onAction?: (action: InterruptOption) => Promise<boolean> | boolean;
  useWebSocket?: boolean;
}

interface DynamicComponentRendererProps {
  component: string;
  props?: JsonObject;
  onAction?: (action: string, payload?: JsonObject) => void;
  onStatusChange?: (id: string, status: string) => void;
}

const MessageList = ({ messages }: MessageListProps) => {
  const { t } = useI18n();

  return (
    <div className="space-y-4">
      {messages.map((msg) => (
        <div
          key={msg.id}
          className="bg-surface-canvas border border-status-success-fg/30 rounded-lg p-6 md:p-4 font-mono"
        >
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-3">
            <span className="text-status-success-fg text-sm sm:text-xs font-semibold uppercase tracking-wider">
              {msg.metadata?.type || msg.role}
            </span>
            {msg.metadata?.title && (
              <span className="text-text-secondary text-sm sm:text-xs">
                - {msg.metadata.title}
              </span>
            )}
            {msg.metadata?.word && (
              <span className="text-text-secondary text-sm sm:text-xs">
                - {msg.metadata.word}
              </span>
            )}
            {msg.isStreaming && (
              <span className="text-status-error-fg text-sm sm:text-xs animate-pulse sm:ms-auto">
                {t("aui:stream.streaming")}
              </span>
            )}
            {!msg.isStreaming && (
              <span className="text-action-info-bg text-sm sm:text-xs sm:ms-auto">
                {t("aui:stream.complete")}
              </span>
            )}
          </div>
          <div className="text-text-primary text-base sm:text-sm whitespace-pre-wrap leading-relaxed">
            {msg.content || (
              <span className="text-text-muted/80 italic">
                {t("aui:stream.waitingContent")}
              </span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
};

const ACTIVITY_STATUS_LABELS: Record<string, MessageKey> = {
  completed: "aui:stream.activityStatuses.completed",
  running: "aui:stream.activityStatuses.running",
  failed: "aui:stream.activityStatuses.failed",
  pending: "aui:stream.activityStatuses.pending",
};

const ActivityProgressBar = ({ activity }: ActivityProgressBarProps) => {
  const { formatter, t } = useI18n();
  const statusKey =
    ACTIVITY_STATUS_LABELS[activity.status ?? "pending"] ??
    "aui:stream.activityStatuses.pending";

  return (
    <div className="bg-surface-canvas border border-border/60 rounded-lg p-4 sm:p-3 font-mono">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
        <span className="text-text-primary font-medium text-base sm:text-sm">
          {activity.name}
        </span>
        <span
          className={`text-sm sm:text-xs px-3 py-1.5 sm:px-2 sm:py-0.5 rounded self-start sm:self-auto ${
            activity.status === "completed"
              ? "bg-status-success-fg/20 text-status-success-fg"
              : activity.status === "running"
                ? "bg-category-sentenceStudy-bg/20 text-category-sentenceStudy-fg"
                : activity.status === "failed"
                  ? "bg-status-error-fg/20 text-status-error-fg"
                  : "bg-category-audiobook-bg/20 text-category-audiobook-fg"
          }`}
        >
          {t(statusKey)}
        </span>
      </div>

      <div className="relative h-3 sm:h-2 bg-surface-raised rounded-full overflow-hidden mb-2">
        <div
          className="absolute h-full bg-action-info-bg transition-all duration-300"
          style={{ width: `${((activity.progress ?? 0) * 100).toFixed(0)}%` }}
        />
      </div>

      <div className="flex items-center justify-between text-sm sm:text-xs text-text-secondary">
        <span>{activity.current_step || t("aui:stream.waiting")}</span>
        <span className="font-semibold">
          {formatter.formatNumber(activity.progress ?? 0, {
            style: "percent",
            maximumFractionDigits: 0,
          })}
        </span>
      </div>
    </div>
  );
};

const ToolCallTimeline = ({ toolCalls }: ToolCallTimelineProps) => {
  const { formatter, t } = useI18n();
  // Group by tool_call_id
  const groupedCalls = toolCalls.reduce<Record<string, AUIEvent[]>>(
    (acc, event) => {
      const id = String(event.tool_call_id || "unknown");
      if (!acc[id]) acc[id] = [];
      acc[id].push(event);
      return acc;
    },
    {},
  );

  return (
    <div className="bg-surface-canvas border border-border/60 rounded-lg p-4 sm:p-3 font-mono">
      <div className="text-text-primary font-medium mb-3 text-base sm:text-sm">
        {t("aui:stream.toolCalls")}
      </div>
      <div className="space-y-3">
        {Object.entries(groupedCalls).map(([id, events]) => {
          const endEvent = events.find(
            (event) => event.type === "aui_tool_call_end",
          );
          const resultEvent = events.find(
            (event) => event.type === "aui_tool_call_result",
          );

          return (
            <div
              key={id}
              className="border-s-2 border-action-info-bg/50 ps-3 sm:ps-2"
            >
              <div className="text-text-primary text-base sm:text-sm">
                {t("aui:stream.helperAction")}
              </div>
              {endEvent && (
                <div className="text-sm sm:text-xs text-text-secondary mt-1">
                  {t(
                    endEvent.status === "success"
                      ? "aui:stream.completed"
                      : "aui:stream.stopped",
                  )}{" "}
                  (
                  {t("aui:stream.durationMilliseconds", {
                    duration: formatter.formatNumber(endEvent.duration_ms ?? 0),
                  })}
                  )
                </div>
              )}
              {resultEvent && (
                <div className="text-sm sm:text-xs text-action-info-bg mt-1">
                  {t("aui:stream.resultReceived")}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const RunStatusBadge = ({ runState }: RunStatusBadgeProps) => {
  const { formatter, t } = useI18n();

  return (
    <div className="bg-surface-canvas border border-border/60 rounded-lg p-4 sm:p-3 font-mono">
      <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
        <span className="text-text-secondary text-sm">
          {t("aui:stream.agentRun")}
        </span>
        {runState.type === "aui_run_started" && (
          <>
            <span className="text-category-sentenceStudy-fg text-base sm:text-sm">
              {t("aui:stream.agentRunning")}
            </span>
            <span className="text-sm sm:text-xs text-text-secondary">
              {runState.task_description}
            </span>
          </>
        )}
        {runState.type === "aui_run_finished" && (
          <>
            <span className="text-status-success-fg text-base sm:text-sm">
              {t("aui:stream.agentFinished")}
            </span>
            <span className="text-sm sm:text-xs text-text-secondary">
              {t("aui:stream.durationMilliseconds", {
                duration: formatter.formatNumber(runState.duration_ms ?? 0),
              })}
            </span>
          </>
        )}
        {runState.type === "aui_run_error" && (
          <>
            <span className="text-status-error-fg text-base sm:text-sm">
              {t("aui:stream.agentFailed")}
            </span>
            <span className="text-sm sm:text-xs text-status-error-fg/80">
              {t("aui:stream.agentFailedMessage")}
            </span>
          </>
        )}
      </div>
    </div>
  );
};

const InterruptBanner = ({
  interrupt,
  onAction,
  useWebSocket = false,
}: InterruptBannerProps) => {
  const { formatter, t } = useI18n();
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [submitted, setSubmitted] = React.useState(false);
  const [selectedAction, setSelectedAction] =
    React.useState<InterruptOption | null>(null);

  const handleAction = async (action: InterruptOption) => {
    setIsSubmitting(true);
    setSelectedAction(action);

    try {
      // Try WebSocket first if available
      if (useWebSocket && onAction) {
        const sent = await onAction(action);
        if (sent) {
          setSubmitted(true);
          setIsSubmitting(false);
          return;
        }
        // Fall through to HTTP if WebSocket send failed
      }

      // Fallback: Send user input via HTTP POST
      const response = await authFetch("/api/aui/input", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: interrupt.id, // Use interrupt_id as session reference
          action: action.action,
          label: action.label,
          interrupt_id: interrupt.id,
        }),
      });

      if (response.ok) {
        setSubmitted(true);
        if (onAction) onAction(action);
      }
    } catch {
      // Silently handle errors
    } finally {
      setIsSubmitting(false);
    }
  };

  // Extract options from payload if available
  const options = interrupt.payload?.options || [];
  const getOptionLabel = (option: InterruptOption | null) => {
    if (!option) return "";
    if (option.action === "confirm") return t("aui:stream.interrupt.confirm");
    if (option.action === "cancel") return t("aui:stream.interrupt.cancel");
    return option.label;
  };

  return (
    <div
      className={`border rounded-lg p-5 sm:p-4 font-mono transition-all ${
        submitted
          ? "bg-status-success-fg/20 border-status-success-fg/50"
          : "bg-status-warning-fg/20 border-status-warning-fg/50"
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-4">
        <div className="flex items-center gap-2">
          <span className="text-xl sm:text-lg">{submitted ? "✅" : "⚠️"}</span>
          <span
            className={`font-semibold text-base sm:text-sm ${submitted ? "text-status-success-fg" : "text-status-warning-fg"}`}
          >
            {t(
              submitted
                ? "aui:stream.interrupt.responseSubmitted"
                : "aui:stream.interrupt.confirmationRequired",
            )}
          </span>
        </div>
        <span className="text-xs text-text-muted sm:ms-auto">
          {t("aui:stream.interrupt.id", { id: interrupt.id?.slice(0, 12) })}
        </span>
      </div>

      {!submitted && (
        <>
          <div className="text-text-primary mb-3 text-base sm:text-sm">
            <span className="text-text-secondary">
              {t("aui:stream.interrupt.reason")}{" "}
            </span>
            <span className="text-status-warning-fg">{interrupt.reason}</span>
          </div>

          {interrupt.requiredAction && (
            <div className="text-text-primary mb-4 text-base sm:text-sm">
              <span className="text-text-secondary">
                {t("aui:stream.interrupt.action")}{" "}
              </span>
              <span className="text-status-warning-fg/80">
                {interrupt.requiredAction}
              </span>
            </div>
          )}

          {/* Structured payload display (excluding options) */}
          {interrupt.payload && (
            <div className="mb-4 p-4 sm:p-3 bg-surface-canvas/50 rounded text-sm sm:text-xs space-y-2 max-h-60 overflow-y-auto">
              {interrupt.payload.plan_type && (
                <div>
                  <span className="text-text-secondary">
                    {t("aui:stream.interrupt.plan")}{" "}
                  </span>
                  <span className="text-action-info-bg">
                    {interrupt.payload.plan_type}
                  </span>
                </div>
              )}
              {interrupt.payload.duration_days && (
                <div>
                  <span className="text-text-secondary">
                    {t("aui:stream.interrupt.duration")}{" "}
                  </span>
                  <span className="text-text-primary">
                    {t("aui:stream.interrupt.days", {
                      count: interrupt.payload.duration_days,
                      formattedCount: formatter.formatNumber(
                        interrupt.payload.duration_days,
                      ),
                    })}
                  </span>
                </div>
              )}
              {interrupt.payload.daily_commitment_minutes && (
                <div>
                  <span className="text-text-secondary">
                    {t("aui:stream.interrupt.dailyTime")}{" "}
                  </span>
                  <span className="text-text-primary">
                    {t("aui:stream.interrupt.minutes", {
                      count: interrupt.payload.daily_commitment_minutes,
                      formattedCount: formatter.formatNumber(
                        interrupt.payload.daily_commitment_minutes,
                      ),
                    })}
                  </span>
                </div>
              )}
              {interrupt.payload.focus_areas && (
                <div>
                  <span className="text-text-secondary">
                    {t("aui:stream.interrupt.focusAreas")}
                  </span>
                  <ul className="mt-1 ms-4 space-y-1">
                    {interrupt.payload.focus_areas.map((area, i) => (
                      <li key={i} className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full ${area.priority === "high" ? "bg-status-error-fg" : "bg-category-voice-bg"}`}
                        />
                        <span className="text-text-primary">{area.skill}</span>
                        <span className="text-text-muted">
                          (
                          {t("aui:stream.interrupt.sessions", {
                            count: area.estimated_sessions ?? 0,
                            formattedCount: formatter.formatNumber(
                              area.estimated_sessions ?? 0,
                            ),
                          })}
                          )
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {interrupt.payload.expected_improvement && (
                <div>
                  <span className="text-text-secondary">
                    {t("aui:stream.interrupt.expectedImprovement")}{" "}
                  </span>
                  <span className="text-status-success-fg">
                    {interrupt.payload.expected_improvement}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Action buttons */}
          {options.length > 0 && (
            <div className="flex flex-col sm:flex-row flex-wrap gap-3 sm:gap-2 mt-4">
              {options.map((option, i) => (
                <button
                  key={i}
                  onClick={() => handleAction(option)}
                  disabled={isSubmitting}
                  className={`w-full sm:w-auto px-6 py-3 sm:px-4 sm:py-2 rounded border transition-all text-base sm:text-sm active:scale-95 ${
                    isSubmitting && selectedAction?.action === option.action
                      ? "bg-status-warning-fg/30 border-status-warning-fg text-status-warning-fg animate-pulse"
                      : option.action === "confirm"
                        ? "bg-status-success-fg/20 border-status-success-fg/50 text-status-success-fg hover:bg-status-success-fg/30"
                        : option.action === "cancel"
                          ? "bg-status-error-fg/20 border-status-error-fg/50 text-status-error-fg hover:bg-status-error-fg/30"
                          : "bg-surface-raised border-border text-text-primary hover:bg-surface-cardHover"
                  } ${isSubmitting ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
                >
                  {getOptionLabel(option)}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {submitted && (
        <div className="text-status-success-fg text-base sm:text-sm">
          {t("aui:stream.interrupt.selected")}{" "}
          <span className="font-bold">{getOptionLabel(selectedAction)}</span>
        </div>
      )}
    </div>
  );
};

// Props: { streamUrl: string (required), onError?: func, onComplete?: func }

/**
 * DynamicComponentRenderer - Loads and renders components from the AUI registry
 */
const DynamicComponentRenderer = ({
  component,
  props,
  onAction,
  onStatusChange,
}: DynamicComponentRendererProps) => {
  const { formatMessage, t } = useI18n();
  const [Component, setComponent] = useState<React.ComponentType<
    Record<string, unknown>
  > | null>(null);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setComponent(null);
    setError(null);
    // Load component from registry
    import(`./registry.js`)
      .then((module) => {
        if (cancelled) return;
        const ComponentClass = module.getComponent(component);
        if (ComponentClass) {
          setComponent(() => ComponentClass);
        } else {
          reportWebActionFailure(
            { code: "aui_component_not_registered" },
            { operation: "aui.component.load" },
          );
          setError(describeMessage("aui:stream.component.displayFailed"));
        }
      })
      .catch((err) => {
        if (cancelled) return;
        reportWebActionFailure(err, { operation: "aui.registry.load" });
        setError(describeMessage("aui:stream.component.displayFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [component, retryKey]);

  if (error) {
    return (
      <section
        role="alert"
        className="rounded border border-status-error-fg/50 p-4 text-sm text-status-error-fg"
      >
        <p>{formatMessage(error)}</p>
        <button
          type="button"
          onClick={() => setRetryKey((value) => value + 1)}
          className="mt-3 rounded border border-status-error-fg/40 px-3 py-2 font-semibold hover:bg-status-error-fg/10"
        >
          {t("aui:stream.retry")}
        </button>
      </section>
    );
  }

  if (!Component) {
    return (
      <div role="status" className="font-mono text-sm text-text-muted">
        {t("aui:stream.component.loading")}
      </div>
    );
  }

  // Wrap lazy-loaded component in Suspense
  return (
    <React.Suspense
      fallback={
        <div className="text-text-muted font-mono text-sm animate-pulse">
          {t("aui:stream.component.rendering", { component })}
        </div>
      }
    >
      <Component
        {...props}
        onAction={onAction}
        onStatusChange={onStatusChange}
      />
    </React.Suspense>
  );
};

// Props: { component: string (required), props?: object }

export default AUIStreamHydrator;
