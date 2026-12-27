import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Link } from "react-router-dom";
import { ArrowUp, Square, X } from "lucide-react";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  type AssistantController,
  type Target,
  type ToolUse,
} from "@noquitlingo/shared/assistant";

export type StudyReport = {
  target: Extract<Target, { kind: "statistics" }>;
  seconds: number;
};

export function AssistantCaption({
  controller,
}: {
  controller: AssistantController;
}) {
  const reply = useSyncExternalStore(controller.subscribe, () => {
    const last = controller
      .get()
      .timeline.findLast((entry) => entry.kind === "message");
    return last?.role === "assistant" && last.text.trim() ? last : null;
  });
  // Never replay a private caption after changing pages, minimizing or closing chat.
  const [seen, setSeen] = useState(reply?.id);
  useEffect(() => {
    if (!reply || reply.id === seen) return;
    const timer = setTimeout(() => setSeen(reply.id), 6000);
    return () => clearTimeout(timer);
  }, [reply, seen]);
  if (!reply || reply.id === seen) return null;
  return (
    <div
      className="pointer-events-none max-w-[min(23rem,100%)] rounded-2xl border border-border-subtle bg-surface-raised px-4 py-2 text-center text-sm shadow-soft"
      role="status"
    >
      <p className="line-clamp-3 break-words" dir="auto">
        {reply.text}
      </p>
    </div>
  );
}

function ToolReceipt({ tool }: { tool: ToolUse }) {
  const { t } = useI18n();
  return (
    <details className="rounded-xl bg-surface-canvas px-3 py-2 text-xs">
      <summary className="cursor-pointer break-words">
        <code>{tool.name}</code> ·{" "}
        {tool.output?.status ?? t("settings:liveAssistant.lab.waiting")}
      </summary>
      <dl className="mt-2 space-y-1">
        <dt>{t("settings:liveAssistant.lab.input")}</dt>
        <dd>
          <pre className="whitespace-pre-wrap break-words">
            {tool.input
              ? JSON.stringify(tool.input, null, 2)
              : t("settings:liveAssistant.lab.missingInput")}
          </pre>
        </dd>
        <dt>{t("settings:liveAssistant.lab.output")}</dt>
        <dd>
          <pre className="whitespace-pre-wrap break-words">
            {tool.output
              ? JSON.stringify(tool.output, null, 2)
              : t("settings:liveAssistant.lab.waiting")}
          </pre>
        </dd>
      </dl>
    </details>
  );
}

export function AssistantConversation({
  controller,
  chat,
  supportsText,
  report,
  status,
  close,
  minimize,
}: {
  controller: AssistantController;
  chat: boolean;
  supportsText: boolean;
  report: StudyReport | null;
  status: string;
  close(): void;
  minimize(): void;
}) {
  const { t, formatter } = useI18n();
  const { timeline, textPending, canInterrupt } = useSyncExternalStore(
    controller.subscribe,
    controller.get,
  );
  const [message, setMessage] = useState("");
  const history = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const input = useRef<HTMLInputElement>(null);
  const showComposer = chat && supportsText;
  useEffect(() => {
    if (showComposer) input.current?.focus({ preventScroll: true });
  }, [showComposer]);
  useLayoutEffect(() => {
    const list = history.current;
    if (list && following.current) list.scrollTop = list.scrollHeight;
  }, [timeline]);
  const send = t("learning:practice.conversation.send");
  const interrupt = t("voice:lab.interactiveWeb.interrupt");
  const label = t("settings:liveAssistant.message");
  return (
    <section
      aria-label={label}
      className="flex min-h-0 w-96 max-w-full flex-col gap-3 rounded-3xl border border-border-default bg-surface-raised p-4 text-sm shadow-xl"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{status}</h2>
        <button
          type="button"
          className="-me-1.5 rounded-full p-2 hover:bg-surface-cardHover"
          onClick={close}
          aria-label={t("common:actions.close")}
        >
          <X size={16} />
        </button>
      </div>
      <div
        ref={history}
        className="min-h-0 space-y-3 overflow-y-auto overscroll-contain"
        onScroll={(event) => {
          const list = event.currentTarget;
          following.current =
            list.scrollHeight - list.clientHeight - list.scrollTop < 32;
        }}
      >
        {report && (
          <div className="rounded-xl bg-surface-canvas p-3">
            <p>
              {formatter.formatDuration(report.seconds)} ·{" "}
              {report.target.start_date} – {report.target.end_date}
            </p>
            <Link to="/performance" className="underline" onClick={minimize}>
              {t("learning:performance.title")}
            </Link>
          </div>
        )}
        {chat &&
          timeline.map((row) =>
            row.kind === "message" ? (
              <div key={row.id}>
                <p className="mb-1 text-xs font-semibold text-text-secondary">
                  {t(
                    row.role === "assistant"
                      ? "voice:conversation.roles.assistant"
                      : "voice:conversation.roles.user",
                  )}
                </p>
                <p
                  className="select-text whitespace-pre-wrap break-words"
                  dir="auto"
                >
                  {row.text}
                </p>
              </div>
            ) : row.kind === "tool" ? (
              <ToolReceipt key={row.id} tool={row} />
            ) : null,
          )}
      </div>
      {showComposer && (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canInterrupt && controller.sendText(message)) setMessage("");
          }}
        >
          <input
            ref={input}
            value={message}
            maxLength={2048}
            onChange={(event) => setMessage(event.target.value)}
            aria-label={label}
            placeholder={label}
            autoComplete="off"
            className="min-w-0 flex-1 rounded-full border border-border-default bg-surface-canvas px-4 py-2.5"
          />
          {canInterrupt ? (
            <button
              className="rounded-full bg-action-secondary-bg p-3 text-action-secondary-fg"
              type="button"
              onClick={() => controller.interrupt()}
              aria-label={interrupt}
              title={interrupt}
            >
              <Square size={16} />
            </button>
          ) : (
            <button
              className="rounded-full bg-action-primary-bg p-3 text-action-primary-fg disabled:opacity-50"
              type="submit"
              disabled={textPending || !message.trim()}
              aria-label={send}
              title={send}
            >
              <ArrowUp size={16} />
            </button>
          )}
        </form>
      )}
    </section>
  );
}
