import type { MessageDescriptor } from "@lumoralingo/i18n";

export type NativeDialogRole = "default" | "destructive";
export type NativeDialogText = string | MessageDescriptor;

interface NativeDialogBaseOptions {
  title: NativeDialogText;
  message?: NativeDialogText;
  confirmLabel?: NativeDialogText;
  dedupeKey?: string;
  signal?: AbortSignal;
}

interface NativeAlertDetails {
  actionLabel: NativeDialogText;
  title: NativeDialogText;
  content: string;
}

export interface NativeAlertOptions extends NativeDialogBaseOptions {
  scrollableDetails?: NativeAlertDetails;
}

export interface NativeDialogDetails {
  actionLabel: string;
  title: string;
  description: string;
  contentLabel: string;
  content: string;
  closeLabel?: string;
}

export interface NativeConfirmOptions extends NativeDialogBaseOptions {
  cancelLabel?: NativeDialogText;
  role?: NativeDialogRole;
  /** Optional native iOS details sheet; other platforms keep their usual prompt. */
  iosDetails?: NativeDialogDetails;
}

export interface NativeDialogRequest {
  id: number;
  kind: "alert" | "confirm";
  title: NativeDialogText;
  message?: NativeDialogText;
  confirmLabel?: NativeDialogText;
  cancelLabel?: NativeDialogText;
  role: NativeDialogRole;
  dedupeKey?: string;
  scrollableDetails?: NativeAlertDetails;
  iosDetails?: NativeDialogDetails;
}

interface PendingNativeDialog {
  request: NativeDialogRequest;
  promise: Promise<boolean>;
  resolve: (confirmed: boolean) => void;
  signal?: AbortSignal;
  abortListener?: () => void;
}

const listeners = new Set<() => void>();
const queue: PendingNativeDialog[] = [];
const DIALOG_PRESENTATION_GAP_MS = 350;
let nextDialogId = 1;
let presentationPaused = false;
let presentationTimer: ReturnType<typeof setTimeout> | null = null;

const emitChange = () => {
  listeners.forEach((listener) => listener());
};

const clearPresentationPause = () => {
  if (presentationTimer) clearTimeout(presentationTimer);
  presentationTimer = null;
  presentationPaused = false;
};

const advancePresentation = () => {
  if (presentationTimer) clearTimeout(presentationTimer);
  presentationPaused = true;
  emitChange();
  presentationTimer = setTimeout(() => {
    presentationTimer = null;
    presentationPaused = false;
    emitChange();
  }, DIALOG_PRESENTATION_GAP_MS);
};

const settleDialog = (id: number, confirmed: boolean) => {
  const index = queue.findIndex((pending) => pending.request.id === id);
  if (index < 0) return;

  const [pending] = queue.splice(index, 1);
  if (pending.signal && pending.abortListener) {
    pending.signal.removeEventListener("abort", pending.abortListener);
  }
  pending.resolve(confirmed);
  if (index === 0) advancePresentation();
};

const enqueueDialog = (
  kind: NativeDialogRequest["kind"],
  options: NativeAlertOptions | NativeConfirmOptions,
) => {
  if (options.signal?.aborted) return Promise.resolve(false);

  const duplicate = options.dedupeKey
    ? queue.find((pending) => pending.request.dedupeKey === options.dedupeKey)
    : undefined;
  if (duplicate) return duplicate.promise;

  let resolve!: (confirmed: boolean) => void;
  const promise = new Promise<boolean>((promiseResolve) => {
    resolve = promiseResolve;
  });
  const iosDetails =
    kind === "confirm"
      ? (options as NativeConfirmOptions).iosDetails
      : undefined;
  const request: NativeDialogRequest = {
    id: nextDialogId,
    kind,
    title: options.title,
    message: options.message,
    confirmLabel: options.confirmLabel,
    cancelLabel:
      kind === "confirm"
        ? (options as NativeConfirmOptions).cancelLabel
        : undefined,
    role:
      kind === "confirm"
        ? ((options as NativeConfirmOptions).role ?? "default")
        : "default",
    dedupeKey: options.dedupeKey,
    ...("scrollableDetails" in options && options.scrollableDetails
      ? { scrollableDetails: { ...options.scrollableDetails } }
      : {}),
    ...(iosDetails ? { iosDetails: { ...iosDetails } } : {}),
  };
  nextDialogId += 1;

  const pending: PendingNativeDialog = {
    request,
    promise,
    resolve,
    signal: options.signal,
  };
  if (options.signal) {
    pending.abortListener = () => settleDialog(request.id, false);
    options.signal.addEventListener("abort", pending.abortListener, {
      once: true,
    });
  }

  const shouldNotify = queue.length === 0;
  queue.push(pending);
  if (shouldNotify) emitChange();
  return promise;
};

export function showNativeAlert(options: NativeAlertOptions): Promise<void> {
  return enqueueDialog("alert", options).then(() => undefined);
}

export function confirmNativeDialog(
  options: NativeConfirmOptions,
): Promise<boolean> {
  return enqueueDialog("confirm", options);
}

export function getActiveNativeDialog(): NativeDialogRequest | null {
  if (presentationPaused) return null;
  return queue[0]?.request ?? null;
}

export function subscribeToNativeDialogs(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resolveNativeDialog(id: number, confirmed: boolean) {
  settleDialog(id, confirmed);
}

export function dismissActiveNativeDialog(confirmed = false) {
  const active = queue[0];
  if (active) settleDialog(active.request.id, confirmed);
}

export function resetNativeDialogsForTests() {
  const hadDialogs = queue.length > 0 || presentationPaused;
  clearPresentationPause();
  const pendingDialogs = queue.splice(0);
  pendingDialogs.forEach((pending) => {
    if (pending.signal && pending.abortListener) {
      pending.signal.removeEventListener("abort", pending.abortListener);
    }
    pending.resolve(false);
  });
  nextDialogId = 1;
  if (hadDialogs) emitChange();
}
