import type { MessageDescriptor } from "@noquitlingo/i18n";

export type NativeNoticeTone = "info" | "success" | "warning";
export type NativeNoticeText = string | MessageDescriptor;

export interface NativeNoticeOptions {
  message: NativeNoticeText;
  title?: NativeNoticeText;
  /** Use only for concise notices that should not wrap. */
  singleLine?: boolean;
  showCloseButton?: boolean;
  tone?: NativeNoticeTone;
  durationMs?: number;
  dedupeKey?: string;
  placement?: "top" | "bottom";
  /** Give compact notices more horizontal room or center wrapped lines. */
  layout?: "wide" | "centered";
  /** Actionable feedback defaults to indefinite; a positive durationMs opts into a timeout. */
  action?: {
    label: NativeNoticeText;
    onPress: () => void;
    showLabel?: boolean;
  };
  /** Optional for local hints that should count only once their card is laid out. */
  onPresented?: () => void;
}

export interface NativeNoticeRequest extends NativeNoticeOptions {
  id: number;
  tone: NativeNoticeTone;
  durationMs: number;
}

const listeners = new Set<() => void>();
const queue: NativeNoticeRequest[] = [];
let nextNoticeId = 1;

const emitChange = () => {
  listeners.forEach((listener) => listener());
};

export function showNativeNotice(options: NativeNoticeOptions) {
  if (options.dedupeKey) {
    const existing = queue.find(
      (notice) => notice.dedupeKey === options.dedupeKey,
    );
    if (existing) return existing.id;
  }

  const shouldNotify = queue.length === 0;
  const id = nextNoticeId++;
  queue.push({
    ...options,
    id,
    tone: options.tone ?? "info",
    durationMs: options.durationMs ?? (options.action ? 0 : 4500),
  });
  if (shouldNotify) emitChange();
  return id;
}

/** Explicit refresh only; never call from a background-error effect. */
export function showRefreshNotice(message: NativeNoticeText) {
  showNativeNotice({
    message,
    tone: "info",
    placement: "top",
    durationMs: 4500,
    dedupeKey: "read-refresh-failed",
  });
}

export function getActiveNativeNotice(): NativeNoticeRequest | null {
  return queue[0] ?? null;
}

export function subscribeToNativeNotices(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function dismissNativeNotice(id: number) {
  const index = queue.findIndex((notice) => notice.id === id);
  if (index < 0) return;
  queue.splice(index, 1);
  if (index === 0) emitChange();
}

export function dismissActiveNativeNotice() {
  const active = queue[0];
  if (active) dismissNativeNotice(active.id);
}

export function resetNativeNoticesForTests() {
  const hadNotices = queue.length > 0;
  queue.splice(0);
  nextNoticeId = 1;
  if (hadNotices) emitChange();
}
