import { useEffect } from "react";
import {
  dismissNativeNotice,
  showNativeNotice,
} from "../../../components/ui/nativeNotice";

/** One notice per blocked operation, never per playback tick. Retire it if the
 * clip leaves the screen or the operation recovers before the notice expires. */
export function useClipFailureNotice(text: string | null) {
  useEffect(() => {
    if (!text) return;
    const id = showNativeNotice({ tone: "warning", message: text });
    return () => dismissNativeNotice(id);
  }, [text]);
}
