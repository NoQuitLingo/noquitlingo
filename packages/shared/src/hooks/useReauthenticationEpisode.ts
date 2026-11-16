import { useSyncExternalStore } from "react";
import { authService } from "@lumoralingo/api";

const subscribe = (listener: () => void) =>
  authService.subscribeReauthentication(listener);
const getSnapshot = () => authService.getReauthenticationEpisode();
const getServerSnapshot = () => null;

/** A stable episode lets UI dismissal survive navigation, not another sign-in. */
export function useReauthenticationEpisode(): number | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
