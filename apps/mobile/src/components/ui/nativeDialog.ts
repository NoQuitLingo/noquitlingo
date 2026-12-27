import type { MessageDescriptor } from "@noquitlingo/i18n";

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
  /** A single media item, using the same thumbnail as its row. */
  coverUri?: string;
  /** Public alternatives in display order; never inherit the primary's headers. */
  coverFallbackUris?: readonly string[];
  scrollableDetails?: NativeAlertDetails;
  cancelLabel?: NativeDialogText;
  role?: NativeDialogRole;
  /** Optional native iOS details sheet; other platforms keep their usual prompt. */
  iosDetails?: NativeDialogDetails;
}

export interface NativePromptOptions extends Omit<
  NativeDialogBaseOptions,
  "dedupeKey"
> {
  cancelLabel?: NativeDialogText;
  inputLabel: NativeDialogText;
  maxLength: number;
}

export type NativeDialogResult = boolean | string;

export interface NativeDialogRequest {
  id: number;
  kind: "alert" | "confirm" | "secure-prompt";
  title: NativeDialogText;
  message?: NativeDialogText;
  confirmLabel?: NativeDialogText;
  cancelLabel?: NativeDialogText;
  role: NativeDialogRole;
  coverUri?: string;
  coverFallbackUris?: readonly string[];
  dedupeKey?: string;
  scrollableDetails?: NativeAlertDetails;
  iosDetails?: NativeDialogDetails;
  input?: { label: NativeDialogText; maxLength: number };
}

interface PendingNativeDialog {
  request: NativeDialogRequest;
  promise: Promise<NativeDialogResult>;
  resolve: (result: NativeDialogResult) => void;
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

const settleDialog = (id: number, result: NativeDialogResult) => {
  const index = queue.findIndex((pending) => pending.request.id === id);
  if (index < 0) return;

  const [pending] = queue.splice(index, 1);
  if (pending.signal && pending.abortListener) {
    pending.signal.removeEventListener("abort", pending.abortListener);
  }
  pending.resolve(result);
  if (index === 0) advancePresentation();
};

const enqueueDialog = (
  kind: NativeDialogRequest["kind"],
  options: NativeAlertOptions | NativeConfirmOptions | NativePromptOptions,
) => {
  if (options.signal?.aborted) return Promise.resolve(false);

  const dedupeKey = "dedupeKey" in options ? options.dedupeKey : undefined;
  const duplicate = dedupeKey
    ? queue.find(
        (pending) =>
          pending.request.kind === kind &&
          pending.request.dedupeKey === dedupeKey,
      )
    : undefined;
  if (duplicate) return duplicate.promise;

  let resolve!: (result: NativeDialogResult) => void;
  const promise = new Promise<NativeDialogResult>((promiseResolve) => {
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
    cancelLabel: "cancelLabel" in options ? options.cancelLabel : undefined,
    ...("coverUri" in options && options.coverUri
      ? { coverUri: options.coverUri }
      : {}),
    ...("coverFallbackUris" in options && options.coverFallbackUris?.length
      ? { coverFallbackUris: [...options.coverFallbackUris] }
      : {}),
    ...("inputLabel" in options && {
      input: { label: options.inputLabel, maxLength: options.maxLength },
    }),
    role:
      kind === "confirm"
        ? ((options as NativeConfirmOptions).role ?? "default")
        : "default",
    dedupeKey,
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
  return enqueueDialog("confirm", options).then((result) => result === true);
}

export function promptNativeSecret(
  options: NativePromptOptions,
): Promise<string | null> {
  return enqueueDialog("secure-prompt", options).then((result) =>
    typeof result === "string" ? result : null,
  );
}

export function getActiveNativeDialog(): NativeDialogRequest | null {
  if (presentationPaused) return null;
  return queue[0]?.request ?? null;
}

export function subscribeToNativeDialogs(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resolveNativeDialog(id: number, result: NativeDialogResult) {
  settleDialog(id, result);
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
