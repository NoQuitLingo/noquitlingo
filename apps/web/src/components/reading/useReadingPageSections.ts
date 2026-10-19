import { useCallback, useEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getAdjacentNavigableEpubTocItems,
  readReadingState,
  type EpubTocItem,
  type NavigableEpubTocNeighbor,
} from "@lumoralingo/shared";
import {
  CacheReadError,
  CLIENT_CACHE_LIMITS,
  readingCoreResource,
  type CacheReadResult,
  type ReadingCore,
} from "@lumoralingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import { getWebClientCache } from "../../lib/webClientCache";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import type { ContentBlock } from "../content/types";
import type { PageReadingLoadedSection } from "./PageReadingRenderer";
import { removeLeadingDuplicateTitleHeading } from "./titleDedup";

type Direction = "previous" | "next";
type Section = PageReadingLoadedSection;
type Navigation = {
  previous: NavigableEpubTocNeighbor | null;
  next: NavigableEpubTocNeighbor | null;
};
const EMPTY_NAVIGATION: Navigation = { previous: null, next: null };
interface Owner {
  root: Section;
  controller: AbortController;
  isCurrent: () => boolean;
  sections: Section[];
  cached: Record<string, Section>;
  expiry: Map<string, number>;
  pending: Map<string, Promise<Section | null>>;
  physicalNavigation: boolean;
  navigation: Map<string, Navigation>;
  pendingNavigation: Map<string, Promise<boolean>>;
  failedNavigation: Set<string>;
}
interface Snapshot {
  owner: Owner;
  sections: Section[];
  cached: Record<string, Section>;
}

/** Staged image-page sections are immutable content, not user-state bundles.
 * The workspace owns the display deadline and writer retirement so eviction
 * cannot silently clamp an active page tracker to the first page. */
export function useReadingPageSections({
  root,
  toc,
  enabled,
  physicalNavigation = false,
  onExpiryChange,
}: {
  root: Section;
  toc: EpubTocItem[];
  enabled: boolean;
  physicalNavigation?: boolean;
  onExpiryChange?: (expiresAt: number | null) => void;
}) {
  const cache = getWebClientCache();
  const { locale } = useI18n();
  const ownerRef = useRef<Owner | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const publish = useCallback(
    (owner: Owner) => {
      if (!owner.isCurrent()) return;
      setSnapshot({ owner, sections: owner.sections, cached: owner.cached });
      onExpiryChange?.(
        owner.expiry.size ? Math.min(...owner.expiry.values()) : null,
      );
    },
    [onExpiryChange],
  );
  const loadNavigation = useCallback(
    (owner: Owner, sourceId: string): Promise<boolean> => {
      if (!owner.isCurrent()) return Promise.resolve(false);
      if (!owner.physicalNavigation || owner.navigation.has(sourceId))
        return Promise.resolve(true);
      const pending = owner.pendingNavigation.get(sourceId);
      if (pending) return pending;
      const work = readReadingState(
        async (path, init) => {
          if (!owner.isCurrent()) throw new CacheReadError("obsolete");
          const response = await authFetch(path, init);
          if (!owner.isCurrent()) throw new CacheReadError("obsolete");
          return response;
        },
        { sourceId },
        owner.controller.signal,
      )
        .then((state) => {
          if (!owner.isCurrent()) return false;
          if (
            state.id !== sourceId ||
            state.core_revision !== owner.root.documentRevision
          )
            throw new CacheReadError("unavailable");
          const neighbor = (
            value: { source_id: string; title: string } | null | undefined,
          ): NavigableEpubTocNeighbor | null =>
            value
              ? {
                  sourceId: value.source_id,
                  item: {
                    id: value.source_id,
                    source_id: value.source_id,
                    title: value.title,
                  },
                }
              : null;
          const navigation = state.reader_bootstrap.navigation;
          // Keep only the bounded indexed neighbors, not account learning data.
          // A sparse publisher TOC must not skip a physical image PAGE.
          owner.navigation.set(sourceId, {
            previous: neighbor(navigation.previous),
            next: neighbor(navigation.next),
          });
          owner.failedNavigation.delete(sourceId);
          publish(owner);
          return true;
        })
        .catch((error: unknown) => {
          if (!owner.isCurrent()) return false;
          if (
            error instanceof CacheReadError &&
            (error.code === "unauthorized" ||
              error.code === "forbidden" ||
              error.code === "not-found")
          ) {
            const scope = cache.getScope();
            owner.controller.abort();
            setSnapshot(null);
            onExpiryChange?.(Date.now());
            if (scope)
              void cache.invalidateScope(scope, ["reading-core"], error.code);
            return false;
          }
          owner.failedNavigation.add(sourceId);
          publish(owner);
          reportWebActionFailure(error, {
            operation: "reading.image_section.navigation",
          });
          return false;
        })
        .finally(() => owner.pendingNavigation.delete(sourceId));
      owner.pendingNavigation.set(sourceId, work);
      return work;
    },
    [cache, onExpiryChange, publish],
  );
  useEffect(() => {
    if (!enabled || !root.documentRevision) return;
    const scope = cache.getScope();
    if (!scope) return;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const controller = new AbortController();
    const owner: Owner = {
      root,
      controller,
      isCurrent: () =>
        ownerRef.current === owner &&
        !controller.signal.aborted &&
        runtimeCurrent() &&
        cache.getScope() === scope &&
        authService.getSessionScope() === scope,
      sections: [root],
      cached: { [root.sourceId]: root },
      expiry: new Map(),
      pending: new Map(),
      physicalNavigation,
      navigation: new Map(),
      pendingNavigation: new Map(),
      failedNavigation: new Set(),
    };
    ownerRef.current = owner;
    publish(owner);
    if (physicalNavigation) void loadNavigation(owner, root.sourceId);
    const unsubscribe = cache.subscribe((change) => {
      if (
        cache.getScope() !== scope ||
        (change.scope === scope &&
          change.kind === "denied" &&
          (!change.domains || change.domains.includes("reading-core")))
      ) {
        controller.abort();
        setSnapshot(null);
        onExpiryChange?.(Date.now());
      }
    });
    return () => {
      controller.abort();
      unsubscribe();
      if (ownerRef.current === owner) ownerRef.current = null;
      onExpiryChange?.(null);
    };
  }, [
    cache,
    enabled,
    loadNavigation,
    locale,
    onExpiryChange,
    physicalNavigation,
    publish,
    root,
  ]);

  const load = useCallback(
    (owner: Owner, sourceId: string): Promise<Section | null> => {
      if (!owner.isCurrent()) return Promise.resolve(null);
      const cached = owner.cached[sourceId];
      const expiresAt = owner.expiry.get(sourceId);
      if (cached && (expiresAt === undefined || expiresAt > Date.now()))
        return Promise.resolve(cached);
      const pending = owner.pending.get(sourceId);
      if (pending) return pending;
      // Resolve the caller on an eligible disk hit while the single-flight
      // conditional read continues. Keep late errors observed and fenced.
      let finish!: (section: Section | null) => void;
      const first = new Promise<Section | null>((resolve) => {
        finish = resolve;
      });
      owner.pending.set(sourceId, first);
      const accept = (result: CacheReadResult<ReadingCore>) => {
        if (!owner.isCurrent()) throw new CacheReadError("obsolete");
        if (result.data.core_revision !== owner.root.documentRevision)
          throw new CacheReadError("unavailable");
        const expiry =
          result.updatedAt +
          CLIENT_CACHE_LIMITS.domains["reading-core"].displayMs;
        if (expiry <= Date.now()) throw new CacheReadError("unavailable");
        // Same-revision revalidation must not reset the renderer's page model.
        const section = owner.cached[sourceId] ?? {
          sourceId: result.data.id,
          title: result.data.title,
          filename:
            typeof result.data.metadata.filename === "string"
              ? result.data.metadata.filename
              : undefined,
          documentRevision: result.data.core_revision,
          imageDeliveryUrls: result.data.metadata.image_delivery_urls,
          blocks: removeLeadingDuplicateTitleHeading(
            result.data.blocks as ContentBlock[],
            result.data.title,
          ),
        };
        owner.cached = {
          ...owner.cached,
          [sourceId]: section,
          [section.sourceId]: section,
        };
        owner.expiry.set(sourceId, expiry);
        owner.expiry.set(section.sourceId, expiry);
        publish(owner);
        finish(section);
      };
      void Promise.resolve()
        .then(() => {
          const resource = readingCoreResource(
            async (path, init) => {
              if (!owner.isCurrent()) throw new CacheReadError("obsolete");
              const response = await authFetch(path, init);
              if (!owner.isCurrent()) throw new CacheReadError("obsolete");
              return response;
            },
            { sourceId, locale, includeSentences: false },
          );
          return cache.read(resource, {
            signal: owner.controller.signal,
            onCached: accept,
          });
        })
        .then(accept)
        .catch((error: unknown) => {
          if (owner.isCurrent())
            reportWebActionFailure(error, {
              operation: "reading.image_section.load",
            });
          finish(null);
        })
        .finally(() => owner.pending.delete(sourceId));
      return first;
    },
    [cache, locale, publish],
  );
  const current =
    snapshot?.owner.root === root && snapshot.owner.isCurrent()
      ? snapshot
      : null;
  const sections = current?.sections ?? [root];
  const previousSource = sections[0]?.sourceId ?? root.sourceId;
  const nextSource = sections[sections.length - 1]?.sourceId ?? root.sourceId;
  const previous = physicalNavigation
    ? (current?.owner.navigation.get(previousSource)?.previous ?? null)
    : getAdjacentNavigableEpubTocItems(toc, previousSource).previous;
  const next = physicalNavigation
    ? (current?.owner.navigation.get(nextSource)?.next ?? null)
    : getAdjacentNavigableEpubTocItems(toc, nextSource).next;
  const previousId = previous?.sourceId;
  const nextId = next?.sourceId;
  useEffect(() => {
    const owner = current?.owner;
    if (!owner) return;
    if (previousId) void load(owner, previousId);
    if (nextId) void load(owner, nextId);
  }, [current?.owner, load, nextId, previousId]);

  const loadAdjacent = useCallback(
    async (direction: Direction) => {
      const owner = ownerRef.current;
      if (!owner || owner.root !== root || !owner.isCurrent())
        return "obsolete" as const;
      const edge =
        direction === "previous"
          ? owner.sections[0]
          : owner.sections[owner.sections.length - 1];
      const edgeSource = edge?.sourceId ?? root.sourceId;
      if (owner.physicalNavigation && !owner.navigation.has(edgeSource)) {
        const loaded = await loadNavigation(owner, edgeSource);
        if (!owner.isCurrent()) return "obsolete" as const;
        if (!loaded) return "unavailable" as const;
      }
      const navigation = owner.physicalNavigation
        ? (owner.navigation.get(edgeSource) ?? EMPTY_NAVIGATION)
        : getAdjacentNavigableEpubTocItems(toc, edgeSource);
      const neighbor = navigation[direction];
      if (!neighbor) return "ready" as const;
      const section = await load(owner, neighbor.sourceId);
      if (!owner.isCurrent()) return "obsolete" as const;
      if (!section) return "unavailable" as const;
      const navigationReady = await loadNavigation(owner, section.sourceId);
      if (!owner.isCurrent()) return "obsolete" as const;
      if (
        !navigationReady ||
        (owner.expiry.get(neighbor.sourceId) ?? Infinity) <= Date.now()
      )
        return "unavailable" as const;
      if (!owner.sections.some((item) => item.sourceId === section.sourceId)) {
        owner.sections =
          direction === "previous"
            ? [section, ...owner.sections]
            : [...owner.sections, section];
        publish(owner);
      }
      return "ready" as const;
    },
    [load, loadNavigation, publish, root, toc],
  );
  const retryNavigation = useCallback(async () => {
    const owner = ownerRef.current;
    if (!owner || owner.root !== root || !owner.isCurrent()) return;
    // Only explicit retry, only failed root/edge reads; no polling or TOC guess.
    for (const sourceId of [...owner.failedNavigation]) {
      await loadNavigation(owner, sourceId);
      if (!owner.isCurrent()) return;
    }
  }, [loadNavigation, root]);
  return {
    sections,
    cached: current?.cached ?? {},
    previous,
    next,
    loadAdjacent,
    navigationFailed: Boolean(current?.owner.failedNavigation.size),
    retryNavigation,
  };
}
