import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  authService,
  getContentUploadDestinations,
  type ContentUploadKind,
} from "@noquitlingo/api";

export interface ContentUploadDestinationChoice {
  id: number;
  name: string;
  destinations: readonly ContentUploadKind[];
  selected: ContentUploadKind | null;
}

export interface SelectedContentUpload<T> {
  source: T;
  destination: ContentUploadKind;
}

/** A client availability filter, not a server upload permission check. */
export function getAvailableContentUploadDestinations(
  name: string,
  comicsEnabled: boolean,
): readonly ContentUploadKind[] {
  const destinations = getContentUploadDestinations(name);
  return comicsEnabled
    ? destinations
    : destinations.filter((destination) => destination !== "comic");
}

/** Selection policy is shared; platforms own picker grants and dialog rendering.
 * No file with multiple enabled destinations is submitted without a choice.
 */
export function useContentUploadSelection<T extends { name: string }>({
  scopeKey,
  comicsEnabled,
  onConfirmed,
}: {
  scopeKey: string | null;
  comicsEnabled: boolean;
  onConfirmed: (sources: readonly SelectedContentUpload<T>[]) => void;
}) {
  type Owner = { scope: string | null; token: object; current: () => boolean };
  type Entry = ContentUploadDestinationChoice & { source: T };
  type Draft = { owner: Owner; entries: Entry[] };
  // Retire open drafts if the set of destinations changes; never silently
  // confirm a file the user may have intended for a newly disabled shelf.
  const token = useMemo(
    () => ({ scopeKey, comicsEnabled }),
    [scopeKey, comicsEnabled],
  );
  // Destination selection is local to the admitted account, independent of
  // credential installation or renewal. Upload requests fence themselves.
  const owner = useRef<Owner>({
    scope: scopeKey,
    token,
    current: authService.captureLocalAdmissionGuard(),
  });
  const nextId = useRef(0);
  const draftRef = useRef<Draft | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);

  const clear = useCallback(() => {
    draftRef.current = null;
    setDraft(null);
  }, []);
  const cancel = useCallback(() => {
    if (owner.current.token !== token || !owner.current.current()) return;
    clear();
  }, [clear, token]);

  useLayoutEffect(() => {
    owner.current = {
      scope: scopeKey,
      token,
      current: authService.captureLocalAdmissionGuard(),
    };
    clear();
    return () => {
      owner.current = { scope: null, token: {}, current: () => false };
      draftRef.current = null;
    };
  }, [clear, scopeKey, token]);

  const request = useCallback(
    (sources: readonly T[], preferred?: ContentUploadKind) => {
      const active = owner.current;
      if (
        !scopeKey ||
        active.token !== token ||
        active.scope !== scopeKey ||
        !active.current()
      ) {
        // No selection took place. Do not report these as unsupported files.
        return null;
      }
      const entries: Entry[] = [];
      for (const source of sources) {
        const destinations = getAvailableContentUploadDestinations(
          source.name,
          comicsEnabled,
        );
        if (
          !destinations.length ||
          (preferred && !destinations.includes(preferred))
        ) {
          continue;
        }
        entries.push({
          id: nextId.current++,
          name: source.name,
          source,
          destinations,
          selected:
            preferred ?? (destinations.length === 1 ? destinations[0]! : null),
        });
      }
      if (!entries.length) return { accepted: 0, rejected: sources.length };
      const previous = draftRef.current;
      const hasDraft = previous?.owner === active;
      const combined = hasDraft ? [...previous.entries, ...entries] : entries;
      // Once a chooser is visible, only its Confirm action may submit it.
      if (!hasDraft && combined.every((entry) => entry.selected !== null)) {
        clear();
        onConfirmed(
          combined.map((entry) => ({
            source: entry.source,
            destination: entry.selected!,
          })),
        );
      } else if (combined.length) {
        const next = { owner: active, entries: combined };
        draftRef.current = next;
        setDraft(next);
      }
      return {
        accepted: entries.length,
        rejected: sources.length - entries.length,
      };
    },
    [clear, comicsEnabled, onConfirmed, scopeKey, token],
  );

  const choose = useCallback(
    (id: number, destination: ContentUploadKind) => {
      const current = draftRef.current;
      if (
        !current ||
        current.owner !== owner.current ||
        current.owner.token !== token ||
        !current.owner.current()
      )
        return;
      const entries = current.entries.map((entry) =>
        entry.id === id && entry.destinations.includes(destination)
          ? { ...entry, selected: destination }
          : entry,
      );
      const next = { ...current, entries };
      draftRef.current = next;
      setDraft(next);
    },
    [token],
  );

  const confirm = useCallback(() => {
    const current = draftRef.current;
    if (
      !current ||
      current.owner !== owner.current ||
      current.owner.token !== token ||
      !current.owner.current() ||
      !current.entries.every((entry) => entry.selected !== null)
    )
      return;
    clear(); // Retire synchronously so repeated clicks cannot enqueue twice.
    onConfirmed(
      current.entries.map((entry) => ({
        source: entry.source,
        destination: entry.selected!,
      })),
    );
  }, [clear, onConfirmed, token]);

  const visible =
    draft?.owner.token === token && draft.owner.current() ? draft : null;
  return {
    data: {
      choices:
        visible?.entries.map(({ source: _source, ...choice }) => choice) ?? [],
      canConfirm: Boolean(
        visible?.entries.length &&
        visible.entries.every((entry) => entry.selected !== null),
      ),
    },
    actions: { request, choose, confirm, cancel },
  };
}
