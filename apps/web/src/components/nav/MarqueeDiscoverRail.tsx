import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { BookOpenText, Check, Headphones, Plus, Radio } from "lucide-react";
import type { SourceDiscoverItem } from "@lumoralingo/api";
import { resolveApiUrl } from "../../utils/backendEndpoint";

export type MarqueePodcastItem = {
  itunes_id: number;
  title: string;
  author?: string;
  genre?: string;
  episode_count: number;
  rss_url?: string;
  artwork_url?: string;
  is_subscribed?: boolean;
};

export type MarqueeSubscribePayload =
  | {
      kind: "discover";
      sourceId: string;
      sourceType: "reading" | "audiobook";
      title: string;
    }
  | {
      kind: "podcast";
      rssUrl: string;
      itunesId: number;
      title: string;
    };

type MarqueeItem = {
  id: string;
  sourceType: "reading" | "audiobook" | "podcast";
  title: string;
  subtitle: string;
  summary: string;
  coverImage?: string;
  meta: string;
  supports?: string[];
  payload: MarqueeSubscribePayload;
  isSubscribed?: boolean;
};

const colorTones = [
  "from-accent-primary/20 via-accent-secondary/20 to-semantic-info/20",
  "from-semantic-warning/25 via-accent-primary/12 to-semantic-info/20",
  "from-semantic-success/25 via-accent-primary/10 to-accent-secondary/18",
  "from-semantic-info/24 via-accent-secondary/16 to-accent-primary/15",
  "from-accent-secondary/24 via-accent-primary/14 to-semantic-warning/16",
];

const withTone = (index: number) => colorTones[index % colorTones.length];

const sourceCoverTones = [
  "from-accent-primary/85 via-accent-secondary/70 to-semantic-info/70",
  "from-semantic-warning/85 via-accent-primary/75 to-semantic-info/65",
  "from-semantic-success/85 via-accent-primary/70 to-accent-secondary/70",
  "from-semantic-info/85 via-accent-secondary/75 to-accent-primary/70",
  "from-accent-secondary/85 via-accent-primary/75 to-semantic-warning/70",
];

const hashSeed = (value: string) => {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
};

const sourceCoverTone = (seed: string) =>
  sourceCoverTones[hashSeed(seed) % sourceCoverTones.length];

const safeTitle = (value: unknown, fallback = "Untitled") => {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
};

const titleGlyph = (value: unknown) => {
  const trimmed = safeTitle(value, "EN");
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return parts[0]?.slice(0, 2).toUpperCase() || "EN";
  return `${parts[0][0] || "E"}${parts[1][0] || "N"}`.toUpperCase();
};

const interleave = <T,>(groups: T[][]) => {
  const max = Math.max(0, ...groups.map((group) => group.length));
  const result: T[] = [];
  for (let i = 0; i < max; i += 1) {
    for (const group of groups) {
      if (group[i]) result.push(group[i]);
    }
  }
  return result;
};

const buildRowItems = (items: MarqueeItem[], minCount: number, offset = 0) => {
  if (items.length === 0) return [];
  const rotated = items
    .slice(offset % items.length)
    .concat(items.slice(0, offset % items.length));
  const result: MarqueeItem[] = [];
  while (result.length < minCount) {
    result.push(rotated[result.length % rotated.length]);
  }
  return result;
};

const getRowMinItems = (width: number) => (width < 640 ? 6 : 9);

const getRowCount = (width: number, maxHeightPx?: number) => {
  const rowHeight = width < 640 ? 210 : 200;
  const gap = width < 640 ? 8 : 10;
  const available =
    typeof maxHeightPx === "number" && Number.isFinite(maxHeightPx)
      ? Math.max(180, maxHeightPx)
      : width < 640
        ? 430
        : 640;
  const estimated = Math.floor((available + gap) / (rowHeight + gap));
  if (width < 640) return Math.min(3, Math.max(2, estimated));
  return Math.min(4, Math.max(2, estimated));
};

const ACCESS_TOKEN_STORAGE_KEY = "access_token";

const getStoredAccessToken = (): string => {
  if (typeof window === "undefined") {
    return "";
  }
  try {
    return window.localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY)?.trim() || "";
  } catch {
    return "";
  }
};

const appendAssetAccessToken = (url: string): string => {
  const token = getStoredAccessToken();
  if (!token) {
    return url;
  }

  try {
    const parsed = new URL(url);
    if (!parsed.pathname.endsWith("/api/content/asset")) {
      return url;
    }
    if (
      parsed.searchParams.has("token") ||
      parsed.searchParams.has("access_token")
    ) {
      return parsed.toString();
    }
    parsed.searchParams.set("token", token);
    return parsed.toString();
  } catch {
    return url;
  }
};

const normalizeBase64Payload = (payload: string): string => {
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = normalized.length % 4;
  if (remainder === 0) {
    return normalized;
  }
  return `${normalized}${"=".repeat(4 - remainder)}`;
};

const inferBase64ImageMime = (base64: string): string => {
  if (base64.startsWith("iVBORw0KGgo")) return "image/png";
  if (base64.startsWith("/9j/")) return "image/jpeg";
  if (base64.startsWith("R0lGOD")) return "image/gif";
  if (base64.startsWith("UklGR")) return "image/webp";
  if (base64.startsWith("PHN2Zy")) return "image/svg+xml";
  return "image/jpeg";
};

const toBase64DataUrl = (value: string): string | undefined => {
  const compact = value.replace(/\s+/g, "");
  if (!compact) {
    return undefined;
  }

  if (/^data:/i.test(compact)) {
    const commaIndex = compact.indexOf(",");
    if (commaIndex <= 0) {
      return compact;
    }
    const header = compact.slice(0, commaIndex + 1);
    const payload = compact.slice(commaIndex + 1);
    if (/;base64,$/i.test(header) && payload) {
      return `${header}${normalizeBase64Payload(payload)}`;
    }
    return compact;
  }

  if (/^image\/[\w.+-]+;base64,/i.test(compact)) {
    const commaIndex = compact.indexOf(",");
    const header = compact.slice(0, commaIndex + 1);
    const payload = compact.slice(commaIndex + 1);
    if (!payload) {
      return undefined;
    }
    return `data:${header}${normalizeBase64Payload(payload)}`;
  }

  const rawPayload = compact.replace(/^base64[:,]?/i, "");
  if (rawPayload.length < 16) {
    return undefined;
  }
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(rawPayload)) {
    return undefined;
  }

  const normalized = normalizeBase64Payload(rawPayload);

  return `data:${inferBase64ImageMime(normalized)};base64,${normalized}`;
};

const resolveCoverImageUrl = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^(data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }
  const base64Url = toBase64DataUrl(trimmed);
  if (base64Url) {
    return base64Url;
  }
  return appendAssetAccessToken(resolveApiUrl(trimmed));
};

function AutoScrollRow({
  speed,
  children,
}: {
  speed: number;
  children: ReactNode;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<number | null>(null);
  const lastTsRef = useRef<number | null>(null);
  const hoverPausedRef = useRef(false);
  const draggingRef = useRef(false);
  const dragStartXRef = useRef(0);
  const dragStartScrollLeftRef = useRef(0);

  const shouldSkipDrag = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return false;
    return target.closest('[data-stop-row-drag="true"]') !== null;
  };

  const step = useCallback(
    (ts: number) => {
      const track = trackRef.current;
      if (!track) return;
      const half = track.scrollWidth / 2;
      if (half <= 0) {
        frameRef.current = window.requestAnimationFrame(step);
        return;
      }
      const last = lastTsRef.current ?? ts;
      const deltaSec = Math.max(0, (ts - last) / 1000);
      lastTsRef.current = ts;
      if (!hoverPausedRef.current && !draggingRef.current) {
        track.scrollLeft += speed * deltaSec;
        if (track.scrollLeft >= half) {
          track.scrollLeft -= half;
        } else if (track.scrollLeft < 0) {
          track.scrollLeft += half;
        }
      }
      frameRef.current = window.requestAnimationFrame(step);
    },
    [speed],
  );

  useEffect(() => {
    frameRef.current = window.requestAnimationFrame(step);
    return () => {
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current);
      }
    };
  }, [step]);

  return (
    <div
      ref={trackRef}
      className="no-scrollbar overflow-x-auto select-none"
      onMouseEnter={() => {
        hoverPausedRef.current = true;
      }}
      onMouseLeave={() => {
        hoverPausedRef.current = false;
      }}
      onPointerDown={(event) => {
        if (shouldSkipDrag(event.target)) {
          return;
        }
        draggingRef.current = true;
        dragStartXRef.current = event.clientX;
        dragStartScrollLeftRef.current = trackRef.current?.scrollLeft || 0;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!draggingRef.current) return;
        const track = trackRef.current;
        if (!track) return;
        event.preventDefault();
        const delta = event.clientX - dragStartXRef.current;
        track.scrollLeft = dragStartScrollLeftRef.current - delta;
      }}
      onPointerUp={(event) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={(event) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
    >
      <div className="flex w-max gap-0">
        {children}
        {children}
      </div>
    </div>
  );
}

export default function MarqueeDiscoverRail({
  readingSources,
  audiobookSources,
  podcastSources,
  subscribedDiscoverSourceIds,
  onSubscribe,
  loading = false,
  errorMessage,
  maxHeightPx,
}: {
  readingSources: SourceDiscoverItem[];
  audiobookSources: SourceDiscoverItem[];
  podcastSources: MarqueePodcastItem[];
  subscribedDiscoverSourceIds?: Set<string>;
  onSubscribe: (payload: MarqueeSubscribePayload) => Promise<void>;
  loading?: boolean;
  errorMessage?: string | null;
  maxHeightPx?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [supportsHover, setSupportsHover] = useState(false);
  const [activeCardId, setActiveCardId] = useState<string | null>(null);
  const [subscribing, setSubscribing] = useState<Record<string, boolean>>({});
  const [subscribed, setSubscribed] = useState<Record<string, boolean>>({});
  const [subscribeError, setSubscribeError] = useState<string | null>(null);
  const [rowCount, setRowCount] = useState(3);
  const [rowMinItems, setRowMinItems] = useState(9);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(hover: hover)");
    const update = () => setSupportsHover(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const update = () => {
      setRowCount(getRowCount(window.innerWidth, maxHeightPx));
      setRowMinItems(getRowMinItems(window.innerWidth));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [maxHeightPx]);

  useEffect(() => {
    if (supportsHover) return;
    const handlePointer = (event: PointerEvent) => {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(event.target as Node)) {
        setActiveCardId(null);
      }
    };
    document.addEventListener("pointerdown", handlePointer);
    return () => document.removeEventListener("pointerdown", handlePointer);
  }, [supportsHover]);

  const items = useMemo<MarqueeItem[]>(() => {
    const reading: MarqueeItem[] = readingSources.map((item) => ({
      id: `reading:${item.source_id}`,
      sourceType: "reading" as const,
      title: safeTitle(item.title),
      subtitle: "Reading source",
      summary:
        item.summary || "Pick a source and start immersive reading sessions.",
      coverImage: resolveCoverImageUrl(item.cover_url),
      meta: item.supports?.slice(0, 2).join(" · ") || "Reading",
      supports: item.supports,
      payload: {
        kind: "discover" as const,
        sourceId: item.source_id,
        sourceType: "reading" as const,
        title: safeTitle(item.title),
      },
      isSubscribed: subscribedDiscoverSourceIds?.has(item.source_id) || false,
    }));

    const audiobook: MarqueeItem[] = audiobookSources.map((item) => ({
      id: `audiobook:${item.source_id}`,
      sourceType: "audiobook" as const,
      title: safeTitle(item.title),
      subtitle: "Audiobook source",
      summary:
        item.summary ||
        "Narrated books with timeline subtitle study when available.",
      coverImage: resolveCoverImageUrl(item.cover_url),
      meta: item.supports?.slice(0, 2).join(" · ") || "Audiobook",
      supports: item.supports,
      payload: {
        kind: "discover" as const,
        sourceId: item.source_id,
        sourceType: "audiobook" as const,
        title: safeTitle(item.title),
      },
      isSubscribed: subscribedDiscoverSourceIds?.has(item.source_id) || false,
    }));

    const podcasts: MarqueeItem[] = podcastSources.map((item) => ({
      id: `podcast:${item.itunes_id}`,
      sourceType: "podcast" as const,
      title: safeTitle(item.title, "Podcast"),
      subtitle: item.author || "Podcast channel",
      summary: item.genre
        ? `Trending in ${item.genre}.`
        : "Popular podcasts to kick off listening practice.",
      coverImage: resolveCoverImageUrl(item.artwork_url),
      meta:
        item.episode_count > 0 ? `${item.episode_count} episodes` : "Trending",
      supports: [],
      payload: {
        kind: "podcast" as const,
        rssUrl: item.rss_url || "",
        itunesId: item.itunes_id,
        title: safeTitle(item.title, "Podcast"),
      },
      isSubscribed: item.is_subscribed,
    }));

    return interleave([reading, podcasts, audiobook]);
  }, [
    audiobookSources,
    podcastSources,
    readingSources,
    subscribedDiscoverSourceIds,
  ]);

  const rows = useMemo(() => {
    if (items.length === 0) return [] as MarqueeItem[][];
    return Array.from({ length: rowCount }, (_, rowIndex) =>
      buildRowItems(items, rowMinItems, rowIndex * 2),
    );
  }, [items, rowCount, rowMinItems]);

  const speeds = useMemo(() => {
    const base = [34, 40, 37, 43];
    return Array.from(
      { length: rowCount },
      (_, idx) => base[idx % base.length],
    );
  }, [rowCount]);

  const rowsHeightStyle = useMemo(() => {
    if (typeof maxHeightPx !== "number" || !Number.isFinite(maxHeightPx)) {
      return undefined;
    }
    return { height: `${Math.max(180, Math.floor(maxHeightPx))}px` };
  }, [maxHeightPx]);

  const edgeFadeStyle: CSSProperties = {
    maskImage:
      "linear-gradient(90deg, transparent 0%, black 8%, black 92%, transparent 100%)",
    WebkitMaskImage:
      "linear-gradient(90deg, transparent 0%, black 8%, black 92%, transparent 100%)",
  };

  const handleSubscribe = async (
    event: MouseEvent<HTMLButtonElement>,
    item: MarqueeItem,
  ) => {
    event.stopPropagation();
    const payload = item.payload;
    if (payload.kind === "podcast" && !payload.rssUrl) return;
    const key = item.id;
    if (subscribing[key]) return;
    try {
      setSubscribeError(null);
      setSubscribing((prev) => ({ ...prev, [key]: true }));
      await onSubscribe(payload);
      setSubscribed((prev) => ({ ...prev, [key]: true }));
    } catch (error) {
      setSubscribeError(
        error instanceof Error ? error.message : "Subscribe failed",
      );
    } finally {
      setSubscribing((prev) => ({ ...prev, [key]: false }));
    }
  };

  const hasItems = items.length > 0;

  return (
    <section ref={containerRef} className="relative">
      <div className="mb-3 flex flex-col gap-2 px-1 sm:px-2">
        <span className="inline-flex w-fit items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
          Start here
        </span>
        <p className="text-sm text-text-muted">
          Subscribe in one tap. Hover or tap a card to preview and add it to
          your library.
        </p>
      </div>

      {errorMessage || subscribeError ? (
        <div className="mb-3 rounded-2xl border border-semantic-warning/40 bg-semantic-warning/10 px-4 py-2 text-sm text-semantic-warning">
          {errorMessage || subscribeError}
        </div>
      ) : null}

      {loading && !hasItems ? (
        <div className="rounded-2xl border border-dashed border-border bg-bg-elevated/70 px-4 py-8 text-center text-sm text-text-muted">
          Loading discovery highlights...
        </div>
      ) : hasItems ? (
        <div className="flex flex-col gap-2" style={rowsHeightStyle}>
          {rows.map((row, rowIndex) => (
            <div
              key={`row-${rowIndex}`}
              className="relative overflow-hidden"
              style={edgeFadeStyle}
            >
              <AutoScrollRow speed={speeds[rowIndex] || 36}>
                {row.map((item, index) => {
                  const cardKey = `${item.id}-${rowIndex}-${index}`;
                  const payload = item.payload;
                  const isSubscribed =
                    item.isSubscribed || subscribed[item.id] || false;
                  const isSubscribing = subscribing[item.id] || false;
                  const isPodcastChannel = payload.kind === "podcast";
                  const entryTypeLabel = isPodcastChannel
                    ? "Channel"
                    : "Source";
                  const canSubscribe =
                    payload.kind === "podcast"
                      ? payload.rssUrl.length > 0
                      : true;
                  const fallbackTone = sourceCoverTone(item.id);
                  const cannotSubscribeReason = canSubscribe
                    ? ""
                    : "RSS unavailable";
                  const isTouchActive =
                    !supportsHover && activeCardId === cardKey;
                  return (
                    <div key={cardKey} className="mr-3 sm:mr-4">
                      <div
                        className="group relative flex h-[210px] w-[150px] flex-col overflow-hidden rounded-2xl border border-border bg-bg-surface/95 shadow-sm backdrop-blur-xl sm:h-[200px] sm:w-[170px]"
                        onClick={() => {
                          if (supportsHover) return;
                          setActiveCardId((prev) =>
                            prev === cardKey ? null : cardKey,
                          );
                        }}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setActiveCardId((prev) =>
                              prev === cardKey ? null : cardKey,
                            );
                          }
                        }}
                      >
                        <div
                          className={`absolute inset-0 bg-gradient-to-br ${withTone(
                            rowIndex + index,
                          )}`}
                        />

                        <span className="absolute right-3 top-3 inline-flex items-center rounded-full border border-border-default bg-bg-surface/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-text-secondary">
                          {entryTypeLabel}
                        </span>

                        {item.coverImage ? (
                          <img
                            src={item.coverImage}
                            alt=""
                            referrerPolicy="no-referrer"
                            className={
                              item.sourceType === "podcast"
                                ? "absolute left-4 top-4 h-14 w-14 rounded-xl border border-border object-cover sm:h-16 sm:w-16"
                                : "absolute left-4 top-4 h-16 w-12 rounded-lg border border-border object-cover sm:h-20 sm:w-14"
                            }
                          />
                        ) : item.sourceType === "podcast" ? (
                          <div className="absolute left-4 top-4 flex h-14 w-14 items-center justify-center rounded-xl border border-border bg-bg-surface/80 text-text-secondary sm:h-16 sm:w-16">
                            <Radio className="h-6 w-6" />
                          </div>
                        ) : (
                          <div className="absolute left-4 top-4 h-16 w-12 overflow-hidden rounded-lg border border-border/80 shadow-sm sm:h-20 sm:w-14">
                            <div
                              className={`absolute inset-0 bg-gradient-to-br ${fallbackTone}`}
                            />
                            <div className="absolute inset-0 bg-[linear-gradient(140deg,rgba(255,255,255,0.25)_0%,rgba(255,255,255,0)_55%)]" />
                            <div className="absolute inset-x-0 top-0 h-1/2 bg-[repeating-linear-gradient(135deg,rgba(255,255,255,0.12),rgba(255,255,255,0.12)_2px,transparent_2px,transparent_6px)]" />
                            <div className="absolute inset-0 flex flex-col justify-between p-1.5 text-white">
                              <span className="text-[11px] font-bold leading-none sm:text-xs">
                                {titleGlyph(item.title)}
                              </span>
                              <span className="inline-flex w-fit items-center gap-1 rounded-full bg-black/25 px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-wide sm:text-[9px]">
                                {item.sourceType === "audiobook" ? (
                                  <Headphones className="h-2.5 w-2.5" />
                                ) : (
                                  <BookOpenText className="h-2.5 w-2.5" />
                                )}
                                {item.sourceType === "audiobook"
                                  ? "Audio"
                                  : "Read"}
                              </span>
                            </div>
                          </div>
                        )}

                        <div className="absolute inset-x-4 bottom-4">
                          <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                            {item.subtitle}
                          </p>
                          <p className="mt-1 line-clamp-2 text-sm font-bold text-text-primary">
                            {item.title}
                          </p>
                          <p className="mt-1 text-[11px] text-text-muted">
                            {item.meta}
                          </p>
                        </div>

                        <div
                          className={`absolute inset-0 flex flex-col justify-end bg-bg-surface/95 p-4 transition-opacity duration-200 ${
                            isTouchActive
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100"
                          }`}
                        >
                          <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                            {isPodcastChannel
                              ? "Podcast Channel"
                              : "Discover Source"}
                          </p>
                          <p className="mt-1 text-sm font-bold text-text-primary">
                            {item.title}
                          </p>
                          <p className="mt-1 line-clamp-3 text-xs text-text-muted">
                            {item.summary}
                          </p>

                          {item.supports && item.supports.length > 0 ? (
                            <div className="mt-2 flex flex-wrap gap-1">
                              {item.supports.slice(0, 3).map((mode) => (
                                <span
                                  key={`${item.id}-${mode}`}
                                  className="rounded-full border border-accent-primary/20 bg-accent-primary/10 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-accent-primary"
                                >
                                  {mode}
                                </span>
                              ))}
                            </div>
                          ) : null}

                          <button
                            type="button"
                            data-stop-row-drag="true"
                            onClick={(event) =>
                              void handleSubscribe(event, item)
                            }
                            disabled={
                              !canSubscribe || isSubscribed || isSubscribing
                            }
                            title={cannotSubscribeReason || undefined}
                            className={`mt-3 inline-flex items-center justify-center gap-1 rounded-full border px-3 py-1.5 text-[11px] font-semibold transition ${
                              isSubscribed
                                ? "border-semantic-success/30 bg-semantic-success/10 text-semantic-success"
                                : "border-border-default bg-bg-elevated text-text-secondary hover:border-accent-primary/40 hover:text-accent-primary"
                            } disabled:cursor-not-allowed disabled:opacity-70`}
                          >
                            {isSubscribed ? (
                              <Check className="h-3 w-3" />
                            ) : (
                              <Plus className="h-3 w-3" />
                            )}
                            {isSubscribed
                              ? "Subscribed"
                              : isSubscribing
                                ? "Subscribing"
                                : canSubscribe
                                  ? isPodcastChannel
                                    ? "Follow Channel"
                                    : "Subscribe Source"
                                  : "Unavailable"}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </AutoScrollRow>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-border bg-bg-elevated/70 px-4 py-8 text-center text-sm text-text-muted">
          No sources available right now. Please refresh and try again.
        </div>
      )}
    </section>
  );
}
