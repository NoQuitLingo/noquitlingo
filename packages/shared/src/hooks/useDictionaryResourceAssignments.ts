import { useEffect, useRef, useState } from "react";
import type {
  DeviceCatalog,
  DeviceResourceConfiguration,
  LocalDictionaryPort,
} from "../localDictionaries/types";
import {
  DICTIONARY_RESOURCE_ASSIGNMENT_LIMIT,
  type DictionaryResourceAssignment,
} from "../localDictionaries/resources";
import {
  dictionaryRequestId,
  LocalDictionaryReadError,
  requestLocalDictionary,
} from "../localDictionaries/reader";

/** Setup-only, explicit consent. Browsing never mutates the resource grant. */
export function useDictionaryResourceAssignments(
  port: LocalDictionaryPort,
  installationId: string,
) {
  const [location, setLocation] = useState({ directory: "", offset: 0 });
  const [data, setData] = useState<DeviceResourceConfiguration>();
  const [draft, setDraft] = useState<DictionaryResourceAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [selectionLimited, setSelectionLimited] = useState(false);
  const revision = useRef<string | undefined>(undefined);
  const saveOwner = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    revision.current = undefined;
    setLocation({ directory: "", offset: 0 });
    setData(undefined);
    setDraft([]);
    setSaved(false);
    setSaving(false);
    setSelectionLimited(false);
    return () => {
      saveOwner.current?.abort();
      saveOwner.current = undefined;
    };
  }, [port, installationId]);
  useEffect(() => {
    const owner = new AbortController();
    setLoading(true);
    setData(undefined);
    setError(undefined);
    void requestLocalDictionary<DeviceResourceConfiguration>(
      port,
      {
        operation: "resources-list",
        installationId,
        ...location,
        requestId: dictionaryRequestId(),
      },
      owner.signal,
    )
      .then((next) => {
        if (owner.signal.aborted) return;
        if (
          next.installationId !== installationId ||
          (revision.current && revision.current !== next.grantRevision)
        )
          throw new LocalDictionaryReadError("source-changed");
        if (!revision.current) {
          revision.current = next.grantRevision;
          setDraft(
            next.grantRevision === "unconfigured"
              ? (next.suggestedAssignments ?? next.assignments)
              : next.assignments,
          );
        }
        setData(next);
      })
      .catch((e) => {
        if (!owner.signal.aborted)
          setError(
            e instanceof LocalDictionaryReadError ? e.code : "read-failed",
          );
      })
      .finally(() => {
        if (!owner.signal.aborted) setLoading(false);
      });
    return () => owner.abort();
  }, [port, installationId, location]);
  const selected = (entry: DictionaryResourceAssignment) =>
    draft.some((a) => a.kind === entry.kind && a.path === entry.path);
  const toggle = (entry: DictionaryResourceAssignment) => {
    if (loading || saving) return;
    setSaved(false);
    const removing = selected(entry);
    if (!removing && draft.length >= DICTIONARY_RESOURCE_ASSIGNMENT_LIMIT) {
      setSelectionLimited(true);
      return;
    }
    setSelectionLimited(false);
    setDraft((current) =>
      removing
        ? current.filter((a) => a.kind !== entry.kind || a.path !== entry.path)
        : current.length >= DICTIONARY_RESOURCE_ASSIGNMENT_LIMIT ||
            current.some((a) => a.kind === entry.kind && a.path === entry.path)
          ? current
          : [...current, entry],
    );
  };
  const save = async () => {
    if (loading || saving || saveOwner.current || !revision.current || error)
      return false;
    const owner = new AbortController();
    saveOwner.current = owner;
    setSaving(true);
    setSaved(false);
    setError(undefined);
    try {
      const catalog = await requestLocalDictionary<DeviceCatalog>(
        port,
        {
          operation: "resources-assign",
          installationId,
          grantRevision: revision.current,
          assignments: draft,
          requestId: dictionaryRequestId(),
        },
        owner.signal,
      );
      if (owner.signal.aborted) return false;
      const source = catalog.sources.find(
        (s) => s.installationId === installationId,
      );
      if (!source?.resourceGrantRevision)
        throw new LocalDictionaryReadError("source-changed");
      revision.current = source.resourceGrantRevision;
      setData(
        (current) =>
          current && {
            ...current,
            grantRevision: revision.current!,
            assignments: draft,
          },
      );
      setSaved(true);
      return true;
    } catch (e) {
      if (!owner.signal.aborted)
        setError(
          e instanceof LocalDictionaryReadError ? e.code : "read-failed",
        );
      return false;
    } finally {
      if (!owner.signal.aborted) setSaving(false);
      if (saveOwner.current === owner) saveOwner.current = undefined;
    }
  };
  return {
    data,
    draft,
    location,
    busy: loading || saving,
    error,
    saved,
    selectionLimited,
    selected,
    toggle,
    save,
    browse: (directory: string, offset = 0) =>
      setLocation({ directory, offset }),
  };
}
