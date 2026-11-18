import type { ComponentProps } from "react";
import CachedImage from "../CachedImage";
import type { ImageRequestAdmission } from "../../hooks/useImageRequestAdmission";

const MAX_CONCURRENT_PODCAST_ARTWORK_REQUESTS = 3;
type ArtworkLoadTask = { start(): void };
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
    )
      pendingArtworkLoads.shift()!.start();
  });
}

const admitArtworkRequest: ImageRequestAdmission = (signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    let started = false;
    let settled = false;
    const release = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", cancel);
      if (started) activeArtworkLoads--;
      else {
        const index = pendingArtworkLoads.indexOf(task);
        if (index >= 0) pendingArtworkLoads.splice(index, 1);
      }
      scheduleDrain();
    };
    const cancel = () => {
      release();
      reject(signal.reason);
    };
    const task: ArtworkLoadTask = {
      start() {
        started = true;
        activeArtworkLoads++;
        resolve(release);
      },
    };
    signal.addEventListener("abort", cancel, { once: true });
    pendingArtworkLoads.push(task);
    scheduleDrain();
  });

/** Cache lookup and warm paint never occupy the Podcast network window. */
export default function PodcastArtworkImage({
  fetchPriority = "low",
  ...props
}: Omit<ComponentProps<typeof CachedImage>, "requestAdmission">) {
  return (
    <CachedImage
      {...props}
      fetchPriority={fetchPriority}
      requestAdmission={admitArtworkRequest}
    />
  );
}
