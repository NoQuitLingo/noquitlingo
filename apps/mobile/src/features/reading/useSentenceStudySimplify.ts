import { useCallback, useEffect, useRef, useState } from "react";
import EventSource from "react-native-sse";
import { usageFailureFromPayload } from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { openSavedTextResult } from "@lumoralingo/shared/local-data";
import { message as describeMessage } from "@lumoralingo/i18n";
import {
  useUsageCapabilities,
  getActionFailureFeedback,
} from "@lumoralingo/shared";
import { getApiBaseUrl } from "../../lib/platform-init";
import { buildAuthenticatedSseOptions } from "../../lib/authenticatedSse";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import { showNativeNotice } from "../../components/ui/nativeNotice";

// A retired view, replaced request or late credential lookup cannot open or
// publish a stream. Completed/error streams release their native connection.
export function useSentenceStudySimplify(
  captureSessionGuard: () => () => boolean,
) {
  const usage = useUsageCapabilities();
  const usageRef = useRef(usage);
  usageRef.current = usage;
  const learningLanguage = useSettingsStore((state) => state.learningLanguage);
  const explanationLocale = useSettingsStore(
    (state) => state.explanationLocale,
  );
  const [simplifiedText, setSimplifiedText] = useState("");
  const [simplifyStage, setSimplifyStage] = useState(0); // 0 = no simplification yet
  const [isSimplifying, setIsSimplifying] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);
  const simplifiedTextRef = useRef("");
  const requestEpoch = useRef(0);
  const close = useCallback(() => {
    requestEpoch.current += 1;
    const stream = eventSourceRef.current;
    eventSourceRef.current = null;
    stream?.removeAllEventListeners();
    stream?.close();
  }, []);
  useEffect(() => close, [close]);

  const simplify = useCallback(
    async (
      params: {
        sentence: string;
        simplify_type: string;
        stage: number;
        prev_sentence?: string;
        next_sentence?: string;
      },
      onUpdate: (text: string, stage: number, done: boolean) => void,
    ) => {
      const current = captureSessionGuard();
      if (!current()) return;
      close();
      const epoch = requestEpoch.current;
      const active = () => current() && requestEpoch.current === epoch;

      setIsSimplifying(true);
      simplifiedTextRef.current = "";
      setSimplifiedText("");
      setSimplifyStage(params.stage);

      const url = `${getApiBaseUrl()}/api/sentence-study/simplify`;

      const saved = await openSavedTextResult({
        kind: "sentence-simplification",
        ...params,
        workflow: "sentence_study",
        learning_language: learningLanguage,
        explanation_locale: explanationLocale ?? "en-US",
      }).catch(() => null);
      const restored = await saved?.read().catch(() => null);
      if (!active()) return;
      if (restored) {
        simplifiedTextRef.current = restored;
        setSimplifiedText(restored);
        setIsSimplifying(false);
        onUpdate(restored, params.stage, true);
        return;
      }
      if (!usageRef.current.canGenerate("text_ai")) {
        setIsSimplifying(false);
        return;
      }
      let failed = false;
      let es: EventSource;
      try {
        const options = await buildAuthenticatedSseOptions({
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify({
            ...params,
            workflow: "sentence_study",
            learning_language: learningLanguage,
            explanation_locale: explanationLocale ?? "en-US",
          }),
          pollingInterval: 0,
        });
        if (!active()) return;
        es = new EventSource(url, options);
      } catch (error) {
        if (!active()) return;
        setIsSimplifying(false);
        reportMobileActionFailure(error, {
          operation: "sentence_study.simplification.open",
        });
        showNativeNotice({
          message: describeMessage(
            "learning:sentenceStudy.errors.helpUnavailable",
          ),
          tone: "warning",
          dedupeKey: "sentence-study-simplify-failed",
        });
        return;
      }

      eventSourceRef.current = es;

      es.addEventListener("message", (event) => {
        if (!active() || eventSourceRef.current !== es) return;
        const data = event.data;
        if (!data) return;

        try {
          const parsed = JSON.parse(data);
          if (parsed.type === "chunk") {
            const newText = (simplifiedTextRef.current || "") + parsed.content;
            simplifiedTextRef.current = newText;
            setSimplifiedText(newText);
            onUpdate(newText, params.stage, false);
          } else if (parsed.type === "error") {
            usageRef.current.reportFailure("text_ai", parsed);
            failed = true;
            setIsSimplifying(false);
            showNativeNotice({
              message: getActionFailureFeedback(parsed).messageDescriptor,
              tone: "warning",
              dedupeKey: "sentence-study-simplify-failed",
            });
            close();
          } else if (parsed.type === "done") {
            const finalStage = parsed.stage || params.stage;
            setSimplifyStage(finalStage);
            setIsSimplifying(false);
            onUpdate(simplifiedTextRef.current || "", finalStage, true);
            if (!failed && simplifiedTextRef.current)
              void saved
                ?.save(simplifiedTextRef.current)
                .catch(() => undefined);
            close();
          }
        } catch (error) {
          reportMobileActionFailure(error, {
            operation: "sentence_study.simplification.parse",
            severity: "warning",
          });
          showNativeNotice({
            message: describeMessage(
              "learning:sentenceStudy.errors.invalidHelpResponse",
            ),
            tone: "warning",
            dedupeKey: "sentence-study-simplify-failed",
          });
          setIsSimplifying(false);
          close();
        }
      });

      es.addEventListener("error", (event: any) => {
        if (!active() || eventSourceRef.current !== es) return;
        let failure: unknown = {
          code: event?.type || "sentence_help_stream_error",
        };
        try {
          failure =
            usageFailureFromPayload(JSON.parse(event?.message ?? "")) ??
            failure;
        } catch {
          /* Native transports can omit the response body. */
        }
        usageRef.current.reportFailure("text_ai", failure);
        reportMobileActionFailure(failure, {
          operation: "sentence_study.simplification.stream",
        });
        setIsSimplifying(false);
        showNativeNotice({
          message: getActionFailureFeedback(failure, {
            messageDescriptor: describeMessage(
              "learning:sentenceStudy.errors.helpUnavailable",
            ),
          }).messageDescriptor,
          tone: "warning",
          dedupeKey: "sentence-study-simplify-failed",
        });
        close();
      });

      es.addEventListener("close" as any, () => {
        if (active() && eventSourceRef.current === es) setIsSimplifying(false);
      });
    },
    [captureSessionGuard, close, explanationLocale, learningLanguage],
  );

  const reset = useCallback(() => {
    close();
    simplifiedTextRef.current = "";
    setSimplifiedText("");
    setSimplifyStage(0); // Reset to 0 = no simplification
    setIsSimplifying(false);
  }, [close]);

  return {
    simplifiedText,
    simplifyStage,
    isSimplifying,
    simplify,
    reset,
  };
}
