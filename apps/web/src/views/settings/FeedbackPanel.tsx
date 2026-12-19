import { useEffect, useId, useRef, useState } from "react";
import { MessagesSquare, Paperclip, X } from "lucide-react";
import {
  authService,
  feedbackApi,
  feedbackImageMimeType,
  FEEDBACK_IMAGE_ACCEPT,
  FEEDBACK_LIMITS,
  isFeedbackImageError,
} from "@lumoralingo/api";
import { refreshCapabilitiesOnRejection } from "@lumoralingo/shared/client-policy";
import { useCacheAdmission, useFeedbackCapability } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { Dialog, DialogButton } from "../../components/ui/Dialog";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { useAuth } from "../../context/AuthContext";
import { getWebClientCache } from "../../lib/webClientCache";

const buttonClass =
  "rounded-lg px-4 py-3 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed";

function Preview({ file }: { file: File }) {
  const [preview, setPreview] = useState<{ file: File; url: string }>();
  const [failedUrl, setFailedUrl] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreview({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  if (preview?.file !== file) return null;
  if (failedUrl === preview.url) {
    // Preview support varies by browser. The original file stays attached.
    return (
      <span
        title={file.name}
        className="line-clamp-3 min-w-0 self-end break-all px-2 pb-1 text-center text-xs"
      >
        {file.name}
      </span>
    );
  }
  return (
    <img
      src={preview.url}
      alt={file.name}
      onError={() => setFailedUrl(preview.url)}
      className="h-full w-full rounded-lg object-contain"
    />
  );
}
export function FeedbackPanel() {
  const { user } = useAuth();
  const admission = useCacheAdmission(getWebClientCache());
  const scope =
    user && !user.isLocalProfile ? authService.getSessionScope() : null;
  return <ScopedFeedback key={`${scope}:${admission.epoch}`} scope={scope} />;
}
function ScopedFeedback({ scope }: { scope: string | null }) {
  const { t, formatter } = useI18n();
  const limitsId = useId();
  const capability = useFeedbackCapability(scope);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"image" | "send" | null>(null);
  const [sent, setSent] = useState(false);
  const screenshotInput = useRef<HTMLInputElement>(null);
  const submission = useRef<{ id: string; context: string } | null>(null);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
    };
  }, []);
  const edited = () => {
    submission.current = null;
    setSent(false);
    setError(null);
  };
  if (!scope) return null;
  if (capability.error || capability.retrying) {
    return (
      <section className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-sm">
        <p className="text-text-secondary" role="status">
          {t("settings:feedback.mobile.loadFailed")}
        </p>
        <button
          type="button"
          disabled={capability.retrying}
          aria-busy={capability.retrying}
          className={`${buttonClass} border border-border-default text-text-primary enabled:hover:bg-surface-raisedHover`}
          onClick={capability.reload}
        >
          {t("settings:feedback.mobile.reload")}
        </button>
      </section>
    );
  }
  if (!capability.data?.enabled) return null;
  const send = async () => {
    if (pending || !message.trim()) return;
    const current = authService.captureRuntimeGuard();
    const controller = new AbortController();
    request.current = controller;
    // Locale can change while a failed draft remains open. Keep automatic
    // metadata with its retry identity so an unchanged report cannot conflict.
    const attempt = submission.current ?? {
      id: crypto.randomUUID(),
      context: JSON.stringify({
        platform: "web",
        locale: document.documentElement.lang,
      }),
    };
    submission.current = attempt;
    const form = new FormData();
    form.append("message", message.trim());
    form.append("context", attempt.context);
    for (const file of files) form.append("screenshots", file);
    setPending(true);
    setError(null);
    try {
      await refreshCapabilitiesOnRejection(
        feedbackApi.submit(form, attempt.id, { signal: controller.signal }),
      );
      if (!mounted.current || !current()) return;
      setSent(true);
      setMessage("");
      setFiles([]);
      submission.current = null;
    } catch (cause) {
      if (mounted.current && current() && !controller.signal.aborted)
        setError(isFeedbackImageError(cause) ? "image" : "send");
    } finally {
      if (mounted.current) setPending(false);
    }
  };
  const close = () => setOpen(false);
  const attachmentsDisabled =
    pending || files.length >= FEEDBACK_LIMITS.screenshots;
  return (
    <section data-testid="settings-feedback">
      <button
        type="button"
        aria-haspopup="dialog"
        className="flex min-h-14 w-full items-center gap-3 py-3 text-start text-base font-medium text-text-primary hover:bg-action-ghost-bgHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring md:min-h-12 md:font-serif md:tracking-wide"
        onClick={() => {
          setSent(false);
          setOpen(true);
        }}
      >
        <MessagesSquare
          aria-hidden="true"
          className="h-5 w-5 shrink-0 text-text-muted md:hidden"
        />
        <span className="min-w-0 flex-1">{t("settings:feedback.title")}</span>
        <ForwardChevronIcon
          aria-hidden="true"
          className="h-4 w-4 shrink-0 text-text-muted"
        />
      </button>
      <Dialog
        isOpen={open}
        onClose={close}
        title={t("settings:feedback.title")}
        presentation="responsive-sheet"
        maxWidth="max-w-lg"
        closeDisabled={pending}
        footer={
          sent ? (
            <DialogButton onClick={close} variant="secondary">
              {t("common:actions.close")}
            </DialogButton>
          ) : undefined
        }
      >
        {sent ? (
          <p role="status" className="text-text-primary">
            {t("settings:feedback.success")}
          </p>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
            className="space-y-4"
          >
            <textarea
              aria-label={t("settings:feedback.message")}
              aria-describedby={limitsId}
              data-testid="feedback-message"
              value={message}
              onChange={(event) => {
                edited();
                setMessage(event.target.value);
              }}
              maxLength={FEEDBACK_LIMITS.message}
              rows={5}
              required
              disabled={pending}
              placeholder={t("settings:feedback.placeholder")}
              className="block w-full rounded-lg border border-input bg-surface-card p-3 text-base text-text-primary placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring md:text-sm"
            />
            <p id={limitsId} className="text-xs text-text-muted">
              {t("settings:feedback.mobile.limits", {
                characters: formatter.formatNumber(FEEDBACK_LIMITS.message),
                screenshots: formatter.formatNumber(
                  FEEDBACK_LIMITS.screenshots,
                ),
                megabytes: formatter.formatNumber(
                  FEEDBACK_LIMITS.imageBytes / (1024 * 1024),
                ),
              })}
            </p>
            <div>
              <button
                type="button"
                disabled={attachmentsDisabled}
                onClick={() => screenshotInput.current?.click()}
                className={`${buttonClass} inline-flex max-w-full items-center gap-2 border border-border-input bg-surface-card text-start text-text-primary transition-colors enabled:hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring`}
              >
                <Paperclip aria-hidden="true" className="h-4 w-4 shrink-0" />
                {t("settings:feedback.attach")}
              </button>
              <input
                ref={screenshotInput}
                aria-label={t("settings:feedback.attach")}
                type="file"
                accept={FEEDBACK_IMAGE_ACCEPT}
                multiple
                disabled={attachmentsDisabled}
                hidden
                onChange={(event) => {
                  const picked = Array.from(event.target.files || []);
                  event.target.value = "";
                  if (!picked.length) return;
                  if (
                    files.length + picked.length >
                      FEEDBACK_LIMITS.screenshots ||
                    picked.some(
                      (file) =>
                        !file.size ||
                        file.size > FEEDBACK_LIMITS.imageBytes ||
                        !feedbackImageMimeType(file.type, file.name),
                    )
                  ) {
                    setError("image");
                    return;
                  }
                  edited();
                  setFiles((previous) => [...previous, ...picked]);
                }}
              />
            </div>
            {files.length ? (
              <ul className="flex flex-wrap gap-3" role="list">
                {files.map((file, index) => (
                  <li
                    className="relative grid size-24 shrink-0 place-items-center rounded-lg border border-border-default bg-surface-raised"
                    key={index}
                  >
                    <Preview file={file} />
                    <button
                      type="button"
                      aria-label={t("settings:feedback.remove", {
                        number: formatter.formatNumber(index + 1),
                      })}
                      className="absolute end-1 top-1 grid size-8 place-items-center rounded-full border border-border-default bg-surface-card text-text-primary shadow-soft hover:bg-surface-cardHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50"
                      disabled={pending}
                      onClick={() => {
                        edited();
                        setFiles((previous) =>
                          previous.filter((_, position) => position !== index),
                        );
                      }}
                    >
                      <X aria-hidden="true" className="size-4" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="text-xs leading-relaxed text-text-muted">
              {t("settings:feedback.privacy")}
            </p>
            {error ? (
              <p role="alert" className="text-text-secondary">
                {t(
                  error === "image"
                    ? "settings:feedback.imageError"
                    : "settings:feedback.error",
                )}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={pending || !message.trim()}
              aria-busy={pending}
              className={
                buttonClass +
                " ms-auto block bg-action-primary-bg text-action-primary-fg hover:bg-action-primary-bgHover"
              }
            >
              {t(
                pending
                  ? "settings:feedback.sending"
                  : "settings:feedback.send",
              )}
            </button>
          </form>
        )}
      </Dialog>
    </section>
  );
}
