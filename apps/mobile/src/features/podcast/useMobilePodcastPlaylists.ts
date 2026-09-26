import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { useCacheAdmission } from "@lumoralingo/shared";
import { CacheReadError } from "@lumoralingo/shared/client-cache";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import {
  getPlaylists,
  prewarmPlaylists,
  type PodcastPlaylist,
} from "../../utils/podcastPlaylists";
import { reconcilePodcastPlaylists } from "./podcastPlaylistState";

const EMPTY: PodcastPlaylist[] = [];

/** Legacy playlist commands remain domain-owned; display follows cache admission.
 * Hidden tabs restore membership only, so an offline tab switch can reuse it. */
export function useMobilePodcastPlaylists(enabled = true) {
  const cache = getMobileClientCache();
  const admission = useCacheAdmission(cache);
  const version = useRef(0);
  const denied = useRef(false);
  const visible = useRef(enabled);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    visible.current = enabled;
  }, [enabled]);
  const [snapshot, setSnapshot] = useState({
    admission,
    items: EMPTY,
    loaded: false,
    failed: false,
  });
  const current = snapshot.admission === admission ? snapshot : null;
  const setPlaylists = useCallback(
    (update: SetStateAction<PodcastPlaylist[]>) => {
      if (cache.getAdmission() !== admission) return;
      version.current += 1;
      clearTimeout(retryTimer.current);
      setSnapshot((previous) => ({
        admission,
        items:
          typeof update === "function"
            ? update(previous.admission === admission ? previous.items : EMPTY)
            : update,
        loaded: true,
        failed: false,
      }));
    },
    [admission, cache],
  );
  const publish = useCallback(
    (items: PodcastPlaylist[], requestVersion: number) => {
      if (
        requestVersion !== version.current ||
        cache.getAdmission() !== admission
      )
        return;
      clearTimeout(retryTimer.current);
      setSnapshot((previous) => ({
        admission,
        loaded: true,
        failed: false,
        items: reconcilePodcastPlaylists(
          previous.admission === admission ? previous.items : EMPTY,
          items,
        ),
      }));
    },
    [admission, cache],
  );
  const prewarm = useCallback(
    async (signal: AbortSignal) => {
      if (
        !admission.scope ||
        cache.getAdmission() !== admission ||
        denied.current ||
        signal.aborted
      )
        return;
      // Observe the foreground version without cancelling an in-flight disk
      // restoration; an aborted warmer must not suppress that valid result.
      const requestVersion = version.current;
      const items = await prewarmPlaylists(signal);
      if (!signal.aborted) publish(items, requestVersion);
    },
    [admission, cache, publish],
  );
  const load = useCallback(
    async function load(force = false, retryHidden = true): Promise<void> {
      clearTimeout(retryTimer.current);
      const cacheOnly = !visible.current;
      if (
        !admission.scope ||
        cache.getAdmission() !== admission ||
        (denied.current && !force)
      )
        return;
      if (force) denied.current = false;
      const requestVersion = ++version.current;
      const accept = (items: PodcastPlaylist[]) =>
        publish(items, requestVersion);
      try {
        accept(await getPlaylists({ onCached: accept, force, cacheOnly }));
      } catch (error) {
        if (
          cacheOnly &&
          retryHidden &&
          error instanceof CacheReadError &&
          error.code === "unavailable" &&
          requestVersion === version.current &&
          cache.getAdmission() === admission
        ) {
          retryTimer.current = setTimeout(() => {
            if (
              !visible.current &&
              requestVersion === version.current &&
              cache.getAdmission() === admission
            )
              void load(false, false);
          }, 750);
        }
        // A hidden disk miss is not a failed visible load. Selection owns live
        // validation/recovery; never import legacy data or fetch while hidden.
        if (
          cacheOnly ||
          requestVersion !== version.current ||
          cache.getAdmission() !== admission
        )
          return;
        setSnapshot((previous) => ({
          admission,
          loaded: true,
          failed: true,
          items: previous.admission === admission ? previous.items : EMPTY,
        }));
      }
    },
    [admission, cache, publish],
  );
  useEffect(() => {
    denied.current = false;
  }, [admission]);
  useEffect(() => {
    void load();
    const unsubscribe = cache.subscribe((event) => {
      if (
        event.kind === "scope" ||
        event.scope !== admission.scope ||
        event.mode === "repair"
      )
        return;
      if (event.domains && !event.domains.includes("podcast-catalog")) return;
      if (event.mode === "refresh") {
        void load();
        return;
      }
      version.current += 1;
      clearTimeout(retryTimer.current);
      // A denial is followed by its ordinary storage invalidation event.
      // Keep it latched until an explicit retry or a new admission.
      if (event.kind === "denied") denied.current = true;
      setSnapshot({
        admission,
        items: EMPTY,
        loaded: true,
        failed: denied.current,
      });
    });
    const refresh = () => {
      if (focusManager.isFocused() && onlineManager.isOnline()) void load();
    };
    const focus = focusManager.subscribe(refresh);
    const online = onlineManager.subscribe(refresh);
    return () => {
      version.current += 1;
      clearTimeout(retryTimer.current);
      unsubscribe();
      focus();
      online();
    };
  }, [admission, cache, enabled, load]);
  return {
    playlists: current?.items ?? EMPTY,
    // A retained neighboring page must not mistake an unknown list for empty.
    loading: !current?.loaded,
    loadFailed: current?.failed === true && !current.items.length,
    load,
    prewarm,
    setPlaylists,
  };
}
