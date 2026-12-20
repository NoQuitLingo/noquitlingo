import { useEffect, useRef, useSyncExternalStore } from "react";
import { useIsFocused } from "expo-router";
import { focusManager } from "@tanstack/react-query";
import { authService } from "@lumoralingo/api";
import { message } from "@lumoralingo/i18n";
import { reopenContinueBook } from "@lumoralingo/shared";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";

const subscribe = (listener: () => void) => focusManager.subscribe(listener);
const foreground = () => focusManager.isFocused();

/** The first presented chapter counts, not subsequent focus or progress events. */
export function useReopenContinueBook(
  sourceId: string | undefined,
  mode: "reading" | "sentence_study",
  visit = sourceId,
) {
  const focused = useIsFocused();
  const active = useSyncExternalStore(subscribe, foreground);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (
      !focused ||
      !active ||
      !visit ||
      !sourceId?.startsWith("epub:") ||
      opened.current === visit
    )
      return;
    opened.current = visit;
    const current = authService.captureRuntimeGuard();
    void reopenContinueBook(sourceId).catch((error) => {
      if (!current()) return;
      reportMobileActionFailure(error, { operation: "home.continue.reopen" });
      showNativeNotice({
        tone: "warning",
        message: message(
          mode === "reading"
            ? "reading:errors.refreshFailed"
            : "learning:sentenceStudy.errors.refreshFailed",
        ),
      });
    });
  }, [active, focused, mode, sourceId, visit]);
}
