import { useCallback, useEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getAdjacentNavigableEpubTocItems,
  type EpubTocItem,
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
interface Owner {
  root: Section;
  controller: AbortController;
  isCurrent: () => boolean;
  sections: Section[];
  cached: Record<string, Section>;
  expiry: Map<string, number>;
  pending: Map<string, Promise<Section | null>>;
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
  onExpiryChange,
}: {
  root: Section;
  toc: EpubTocItem[];
  enabled: boolean;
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
    };
    ownerRef.current = owner;
    publish(owner);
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
  }, [cache, enabled, locale, onExpiryChange, publish, root]);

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
  const previous = getAdjacentNavigableEpubTocItems(
    toc,
    sections[0]?.sourceId,
  ).previous;
  const next = getAdjacentNavigableEpubTocItems(
    toc,
    sections[sections.length - 1]?.sourceId,
  ).next;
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
      const neighbor = getAdjacentNavigableEpubTocItems(toc, edge?.sourceId)[
        direction
      ];
      if (!neighbor) return "ready" as const;
      const section = await load(owner, neighbor.sourceId);
      if (!owner.isCurrent()) return "obsolete" as const;
      if (
        !section ||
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
    [load, publish, root, toc],
  );
  return {
    sections,
    cached: current?.cached ?? {},
    previous,
    next,
    loadAdjacent,
  };
}
