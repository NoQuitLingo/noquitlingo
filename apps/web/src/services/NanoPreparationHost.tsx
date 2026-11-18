import { useEffect } from "react";
import { useAuth } from "../context/AuthContext";
import { useGlobalState } from "../context/GlobalContext";
import { webNanoPreparation } from "./NanoSpeechService";

export function NanoPreparationHost() {
  const { user, loading } = useAuth();
  const {
    state: { settings, preferencesHydrated },
  } = useGlobalState();
  const requiresVerification = Boolean(
    user?.email_verification_required && user.is_verified !== true,
  );
  const enabled =
    !loading &&
    Boolean(user) &&
    !requiresVerification &&
    preferencesHydrated &&
    settings.lookupPronunciationSource === "client";
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (retry = false) => {
      if (document.visibilityState !== "visible") return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        void (retry ? webNanoPreparation.retry() : webNanoPreparation.ensure());
      }, 0);
    };
    const visible = () => schedule(true);
    const online = () => schedule(true);
    schedule();
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", online);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", online);
    };
  }, [enabled]);
  return null;
}
