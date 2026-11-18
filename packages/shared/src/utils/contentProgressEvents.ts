export type ContentProgressSourceType =
  "epub" | "plain_text" | "podcast" | "audiobook" | "comic" | "pdf";

export type ContentProgressStatus = "progress" | "finished";

export type ContentProgressOrigin = "web" | "mobile" | "backend" | "unknown";

export interface ContentProgressChangedEvent {
  sourceType: ContentProgressSourceType;
  contentId?: string;
  sourceId?: string;
  status: ContentProgressStatus;
  origin?: ContentProgressOrigin;
}

type ContentProgressListener = (event: ContentProgressChangedEvent) => void;

const listeners = new Set<ContentProgressListener>();

export function subscribeContentProgressChanged(
  listener: ContentProgressListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyContentProgressChanged(
  event: ContentProgressChangedEvent,
): void {
  for (const listener of Array.from(listeners)) {
    listener(event);
  }
}
