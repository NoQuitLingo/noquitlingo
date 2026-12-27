import { useLayoutEffect, useRef } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import type { DictionaryPresentationSession } from "@noquitlingo/shared/local-dictionaries/presentation";
import type { DictionaryViewerCommand } from "@noquitlingo/shared/local-dictionaries/presentation-view-model";

/** Sandboxed opaque-origin frame. Never use srcdoc or publisher markup here,
 * and never accept messages solely because they contain a known capability. */
export function DictionaryHtmlView({
  url,
  session,
  scrollOffset,
  onEvent,
  commandRef,
}: {
  url: string;
  session: DictionaryPresentationSession;
  scrollOffset: number;
  onEvent: (event: unknown) => void;
  commandRef: React.RefObject<
    ((command: DictionaryViewerCommand) => void) | undefined
  >;
}) {
  const { t } = useI18n();
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef({ onEvent, scrollOffset });
  useLayoutEffect(() => {
    latest.current = { onEvent, scrollOffset };
  });
  // A local document can become ready before passive effects run. Bind the
  // listener in the mounting commit so the first ready/action cannot be lost.
  useLayoutEffect(() => {
    const activeFrame = frame.current;
    commandRef.current = (command) =>
      activeFrame?.contentWindow?.postMessage(command, "*");
    const message = (event: MessageEvent) => {
      if (
        event.source !== activeFrame?.contentWindow ||
        event.origin !== "null"
      )
        return;
      latest.current.onEvent(event.data);
      if (
        event.data?.type === "ready" &&
        event.data.presentationId === session.presentationId &&
        event.data.capability === session.capability
      )
        activeFrame?.contentWindow?.postMessage(
          {
            type: "restore-scroll",
            presentationId: session.presentationId,
            capability: session.capability,
            value: latest.current.scrollOffset,
          },
          "*",
        );
    };
    window.addEventListener("message", message);
    return () => {
      activeFrame?.contentWindow?.postMessage(
        {
          type: "stop-audio",
          presentationId: session.presentationId,
          capability: session.capability,
        },
        "*",
      );
      commandRef.current = undefined;
      window.removeEventListener("message", message);
    };
  }, [session.presentationId, session.capability, commandRef]);
  // The privileged host issued this exact capability-scoped URL. Reject all
  // substitution even if a caller accidentally passes an unrelated app URL.
  if (
    url !== session.assetBase.slice(0, -6) + "document" ||
    !url.startsWith("noquitlingo-dictionary://assets/dictionary/")
  )
    return null;
  return (
    <iframe
      ref={frame}
      src={url}
      title={t("dictionary:embeddedContentTitle")}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="h-full w-full border-0"
    />
  );
}
