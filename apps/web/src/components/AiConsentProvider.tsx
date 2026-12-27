import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  aiConsentPromptCopy,
  type AiConsentPrompt,
  type AiConsentPolicy,
} from "@noquitlingo/shared";
import { ConsentContext } from "../hooks/useAiPermissions";
import { webConsent } from "../hooks/webAiConsent";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../lib/webClientCache";
import { ConfirmDialog } from "./ui/Dialog";
import { useOptionalToast } from "./ui/Toast";
import { ForwardChevronIcon } from "./ui/DirectionalIcons";

type Prompt = AiConsentPrompt & { finish: (approved: boolean) => void };
export function AiConsentProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Prompt | null>(null);
  const { t } = useI18n();
  const toast = useOptionalToast();
  useEffect(
    () =>
      webConsent.bindAiConsentSync(
        getWebClientCache(),
        getWebClientReadQueryClient(),
      ),
    [],
  );
  const policy = useMemo<AiConsentPolicy>(
    () => ({
      store: webConsent,
      notify(key) {
        toast?.addToast(
          t(`settings:aiConsent.${key}`),
          key === "checking" ? "info" : "warning",
        );
      },
      prompt(input) {
        if (input.signal.aborted) return Promise.resolve(false);
        return new Promise((resolve) => {
          const cancel = () => finish(false);
          const finish = (approved: boolean) => {
            input.signal.removeEventListener("abort", cancel);
            setRequest(null);
            resolve(approved);
          };
          input.signal.addEventListener("abort", cancel, { once: true });
          setRequest({ ...input, finish });
        });
      },
    }),
    [t, toast],
  );
  return (
    <ConsentContext.Provider value={policy}>
      {children}
      {request && <PermissionDialog request={request} />}
    </ConsentContext.Provider>
  );
}

function PermissionDialog({ request }: { request: Prompt }) {
  const i18n = useI18n();
  const [expanded, setExpanded] = useState(false);
  const navigate = useNavigate();
  const copy = aiConsentPromptCopy(request, i18n);
  const confirm = () => {
    const settings = request.kind === "withdrawn";
    request.finish(!settings);
    if (settings) void navigate("/settings#ai-permissions");
  };
  return (
    <ConfirmDialog
      isOpen
      onClose={() => request.finish(false)}
      onConfirm={confirm}
      title={copy.title}
      cancelText={copy.cancelLabel}
      confirmText={copy.confirmLabel}
      message={
        <>
          <p className="whitespace-pre-line">{copy.message}</p>
          {copy.details && (
            <>
              <button
                type="button"
                aria-expanded={expanded}
                className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-text-primary"
                onClick={() => setExpanded(!expanded)}
              >
                {i18n.t("settings:aiConsent.privacy")}
                <ForwardChevronIcon
                  size={16}
                  className={expanded ? "rotate-90" : ""}
                />
              </button>
              {expanded && (
                <div className="mt-1 whitespace-pre-line rounded-xl bg-surface-subtle p-4 text-sm leading-relaxed">
                  {copy.details}
                </div>
              )}
            </>
          )}
        </>
      }
    />
  );
}
