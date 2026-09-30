import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  authService,
  libraryEntriesApi,
  type ImportedLibraryKind,
} from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { useCacheAdmission } from "./useCacheAdmission";

export type LibraryEntryRemovalTarget = {
  kind: ImportedLibraryKind;
  itemId: string;
  title: string;
};

export type LibraryEntryRemovalSelection = {
  readonly target: Readonly<LibraryEntryRemovalTarget>;
  readonly signal: AbortSignal;
};

type Options = {
  cache: ClientReadCache;
  onRemoved?: (target: Readonly<LibraryEntryRemovalTarget>) => void;
  onFailure?: (error: unknown, selection: LibraryEntryRemovalSelection) => void;
};
type Actions = {
  request(target: LibraryEntryRemovalTarget): void;
  cancel(selection: LibraryEntryRemovalSelection): void;
  confirm(selection: LibraryEntryRemovalSelection): Promise<void>;
};
type Prepared = {
  selection: LibraryEntryRemovalSelection;
  controller: AbortController;
  runtimeCurrent: () => boolean;
  pending: Promise<void> | null;
};
type View = {
  key: object;
  prepared: Prepared;
  isRemoving: boolean;
  failed: boolean;
};

/** Confirmation owns account membership only, never downloads or learning data.
 * Transport and successful mutation invalidation remain in libraryEntriesApi. */
export function useLibraryEntryRemoval({
  cache,
  onRemoved,
  onFailure,
}: Options) {
  const admission = useCacheAdmission(cache);
  const key = useMemo(() => ({ cache, admission }), [cache, admission]);
  const committed = useRef<{
    key: object;
    actions: Actions;
    checkAdmission(): void;
  } | null>(null);
  const callbacks = useRef<Pick<Options, "onRemoved" | "onFailure">>({});
  const [view, setView] = useState<View | null>(null);

  useLayoutEffect(() => {
    callbacks.current = { onRemoved, onFailure };
  }, [onRemoved, onFailure]);

  useLayoutEffect(() => {
    let active = true;
    let current: Prepared | null = null;
    // A still-visible card must not borrow the next runtime while cache auth
    // admission is catching up. Only a newly committed owner can prepare it.
    const ownerRuntimeCurrent = authService.captureRuntimeGuard();
    const admitted = () =>
      active &&
      ownerRuntimeCurrent() &&
      Boolean(admission.scope) &&
      cache.getAdmission() === admission;

    const retire = (prepared: Prepared) => {
      if (current !== prepared) return;
      current = null;
      if (active) setView(null);
      prepared.controller.abort();
    };
    const stillCurrent = (prepared: Prepared) => {
      if (
        current === prepared &&
        admitted() &&
        prepared.runtimeCurrent() &&
        !prepared.selection.signal.aborted
      ) {
        return true;
      }
      // A late completion may retire itself, but can never clear a newer choice.
      if (current === prepared) retire(prepared);
      return false;
    };
    const checkAdmission = () => {
      if (current) stillCurrent(current);
    };

    const actions: Actions = {
      request(target) {
        checkAdmission();
        if (!admitted() || current?.pending) return;
        if (
          !["reading", "comic", "audiobook"].includes(target.kind) ||
          typeof target.itemId !== "string" ||
          !target.itemId.trim()
        ) {
          return;
        }
        const snapshot = Object.freeze({
          kind: target.kind,
          itemId: target.itemId,
          title: target.title,
        });
        const runtimeCurrent = authService.captureRuntimeGuard();
        if (current) retire(current);
        // Abort observers may unmount, hand off accounts, or choose another item.
        if (!admitted() || !runtimeCurrent() || current) return;
        const controller = new AbortController();
        const prepared: Prepared = {
          selection: Object.freeze({
            target: snapshot,
            signal: controller.signal,
          }),
          controller,
          runtimeCurrent,
          pending: null,
        };
        current = prepared;
        setView({ key, prepared, isRemoving: false, failed: false });
      },
      cancel(selection) {
        const prepared = current;
        if (
          !prepared ||
          prepared.selection !== selection ||
          !stillCurrent(prepared) ||
          prepared.pending
        ) {
          return;
        }
        retire(prepared);
      },
      confirm(selection) {
        const prepared = current;
        if (
          !prepared ||
          prepared.selection !== selection ||
          !stillCurrent(prepared)
        ) {
          return Promise.resolve();
        }
        if (prepared.pending) return prepared.pending;

        // Install the shared promise synchronously, before transport can run or
        // React can flush a second press. Recheck ownership before the await too.
        const pending = Promise.resolve().then(async () => {
          if (!stillCurrent(prepared)) return;
          try {
            await libraryEntriesApi.remove(
              prepared.selection.target.kind,
              prepared.selection.target.itemId,
              { signal: prepared.selection.signal },
            );
          } catch (error) {
            if (!stillCurrent(prepared)) return;
            prepared.pending = null;
            setView({ key, prepared, isRemoving: false, failed: true });
            try {
              callbacks.current.onFailure?.(error, prepared.selection);
            } catch {
              // Diagnostics cannot replace the safe, retryable failure state.
            }
            return;
          }
          if (!stillCurrent(prepared)) return;
          retire(prepared);
          // Abort listeners may themselves switch accounts or unmount the view.
          if (!admitted() || !prepared.runtimeCurrent()) return;
          try {
            callbacks.current.onRemoved?.(prepared.selection.target);
          } catch {
            // The mutation is committed; a feedback callback cannot undo it or
            // turn it into a retryable mutation failure.
          }
        });
        prepared.pending = pending;
        setView({ key, prepared, isRemoving: true, failed: false });
        return pending;
      },
    };

    committed.current = { key, actions, checkAdmission };
    const unsubscribe = cache.subscribe(checkAdmission);
    return () => {
      active = false;
      unsubscribe();
      if (committed.current?.key === key) committed.current = null;
      if (current) retire(current);
    };
  }, [admission, cache, key]);

  useLayoutEffect(() => {
    committed.current?.checkAdmission();
  });

  const actions = useMemo<Actions>(
    () => ({
      request(target) {
        if (committed.current?.key === key)
          committed.current.actions.request(target);
      },
      cancel(selection) {
        if (committed.current?.key === key)
          committed.current.actions.cancel(selection);
      },
      confirm(selection) {
        return committed.current?.key === key
          ? committed.current.actions.confirm(selection)
          : Promise.resolve();
      },
    }),
    [key],
  );
  const visible =
    view?.key === key &&
    cache.getAdmission() === admission &&
    view.prepared.runtimeCurrent() &&
    !view.prepared.selection.signal.aborted
      ? view
      : null;

  return {
    data: {
      selection: visible?.prepared.selection ?? null,
      isRemoving: visible?.isRemoving ?? false,
      failed: visible?.failed ?? false,
    },
    actions,
  };
}
