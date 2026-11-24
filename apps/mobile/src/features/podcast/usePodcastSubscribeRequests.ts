import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { authService, type PodcastFeed } from "@lumoralingo/api";
import {
  usePodcastMutations,
  type PodcastQueryScopeOptions,
} from "@lumoralingo/shared";

// null represents an in-flight save; an entry with a feed is a server receipt.
const NO_REQUESTS: ReadonlyMap<string, PodcastFeed | null> = new Map();

export function usePodcastSubscribeRequests({
  scopeKey,
  enabled,
}: PodcastQueryScopeOptions) {
  const { subscribe } = usePodcastMutations({ scopeKey, enabled });
  const owner = useMemo(() => ({ pending: new Set<string>() }), [scopeKey]);
  const active = useRef<typeof owner | null>(owner);
  useLayoutEffect(() => {
    active.current = owner;
    return () => {
      active.current = null;
    };
  }, [owner]);
  const [state, setState] = useState<{
    owner: typeof owner;
    requests: ReadonlyMap<string, PodcastFeed | null>;
  }>({ owner, requests: NO_REQUESTS });

  const submit = useCallback(
    async (rssUrl: string, title: string) => {
      if (!enabled || owner.pending.has(rssUrl)) return undefined;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const isCurrent = () => active.current === owner && runtimeCurrent();
      if (!isCurrent()) return undefined;
      const publish = (feed: PodcastFeed | null | undefined) => {
        setState((previous) => {
          const requests = new Map(
            previous.owner === owner ? previous.requests : NO_REQUESTS,
          );
          if (feed === undefined) requests.delete(rssUrl);
          else requests.set(rssUrl, feed);
          return { owner, requests };
        });
      };
      owner.pending.add(rssUrl);
      publish(null);
      try {
        const feed = await subscribe(rssUrl, title);
        if (!isCurrent()) return undefined;
        publish(feed);
        return feed;
      } catch (error) {
        if (isCurrent()) {
          publish(undefined);
          throw error;
        }
      } finally {
        owner.pending.delete(rssUrl);
        if (active.current === owner && !runtimeCurrent()) publish(undefined);
      }
      return undefined;
    },
    [enabled, owner, subscribe],
  );

  const forget = useCallback(
    (feedId: number) => {
      setState((previous) => {
        if (previous.owner !== owner) return previous;
        const requests = new Map(previous.requests);
        for (const [url, feed] of requests) {
          if (feed?.id === feedId) requests.delete(url);
        }
        return { owner, requests };
      });
    },
    [owner],
  );

  return {
    requests: state.owner === owner ? state.requests : NO_REQUESTS,
    submit,
    forget,
  };
}
