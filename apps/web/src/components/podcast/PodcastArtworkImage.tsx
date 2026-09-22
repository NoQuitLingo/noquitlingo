import { useEffect, useRef, useState } from "react";
import type { ImgHTMLAttributes, SyntheticEvent } from "react";
import CachedImage from "../CachedImage";

const MAX_CONCURRENT_PODCAST_ARTWORK_REQUESTS = 3;

type ArtworkLoadTask = {
  cancelled: boolean;
  started: boolean;
  settled: boolean;
  start: () => void;
};

const pendingArtworkLoads: ArtworkLoadTask[] = [];
let activeArtworkLoads = 0;
let drainScheduled = false;

function scheduleDrain(): void {
  if (drainScheduled) return;
  drainScheduled = true;
  queueMicrotask(() => {
    drainScheduled = false;
    while (
      activeArtworkLoads < MAX_CONCURRENT_PODCAST_ARTWORK_REQUESTS &&
      pendingArtworkLoads.length > 0
    ) {
      const task = pendingArtworkLoads.shift();
      if (!task || task.cancelled) continue;
      task.started = true;
      activeArtworkLoads += 1;
      task.start();
    }
  });
}

function enqueueArtworkLoad(start: () => void) {
  const task: ArtworkLoadTask = {
    cancelled: false,
    started: false,
    settled: false,
    start,
  };

  const settle = () => {
    if (!task.started || task.settled) return;
    task.settled = true;
    activeArtworkLoads = Math.max(0, activeArtworkLoads - 1);
    scheduleDrain();
  };

  pendingArtworkLoads.push(task);
  scheduleDrain();

  return {
    complete: settle,
    cancel: () => {
      if (task.cancelled) return;
      task.cancelled = true;
      settle();
      scheduleDrain();
    },
  };
}

type PodcastArtworkImageProps = Omit<
  ImgHTMLAttributes<HTMLImageElement>,
  "src"
> & {
  src: string;
  onUnavailable?: () => void;
};

export default function PodcastArtworkImage({
  src,
  onLoad,
  onError,
  fetchPriority = "low",
  ...props
}: PodcastArtworkImageProps) {
  const [activeSrc, setActiveSrc] = useState<string | null>(null);
  const completeRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const task = enqueueArtworkLoad(() => setActiveSrc(src));
    completeRef.current = task.complete;

    return () => {
      task.cancel();
      completeRef.current = () => undefined;
    };
  }, [src]);

  if (activeSrc !== src) return null;

  const complete = (
    event: SyntheticEvent<HTMLImageElement>,
    failed: boolean,
  ) => {
    completeRef.current();
    if (failed) onError?.(event);
    else onLoad?.(event);
  };

  return (
    <CachedImage
      {...props}
      src={src}
      loading="eager"
      fetchPriority={fetchPriority}
      onSettled={() => completeRef.current()}
      onLoad={(event) => complete(event, false)}
      onError={(event) => complete(event, true)}
    />
  );
}
