import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DeviceLookupResult,
  DictionaryHtmlBody,
  LocalDictionaryErrorCode,
  LocalDictionaryPort,
} from "../localDictionaries/types";
import { LOCAL_DICTIONARY_LIMITS } from "../localDictionaries/types";
import {
  dictionaryRequestId,
  LocalDictionaryReadError,
  requestLocalDictionary,
} from "../localDictionaries/reader";

/** Retain only one bounded duplicate-reference page; never concatenate all keys
 * or load every matching MDX body. Original-case query is a distinct input. */
export function useDeviceDictionaryEntries(options: {
  port?: LocalDictionaryPort;
  installationId: string;
  revision: string;
  query: string;
  body: DictionaryHtmlBody;
}) {
  const query = options.body.lookupQuery ?? options.query;
  const [page, setPage] = useState({
    body: options.body,
    offset: 0,
    selected: 0,
  });
  const [pending, setPending] = useState(false);
  const [code, setCode] = useState<LocalDictionaryErrorCode>();
  const work = useRef<AbortController | undefined>(undefined);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      work.current?.abort();
    };
  }, []);
  const loadPage = useCallback(
    async (offset: number) => {
      if (
        !options.port ||
        work.current ||
        offset < 0 ||
        offset >= page.body.total
      )
        return;
      const controller = new AbortController();
      work.current = controller;
      setPending(true);
      setCode(undefined);
      try {
        const result = await requestLocalDictionary<DeviceLookupResult>(
          options.port,
          {
            operation: "lookup",
            installationId: options.installationId,
            query,
            offset,
            requestId: dictionaryRequestId(),
          },
          controller.signal,
        );
        if (
          result.revision !== options.revision ||
          result.source.installationId !== options.installationId
        )
          throw new LocalDictionaryReadError("source-changed");
        if (
          result.status !== "found" ||
          result.body.documents.length > LOCAL_DICTIONARY_LIMITS.pageSize ||
          !result.body.documents.length
        )
          throw new LocalDictionaryReadError("read-failed");
        if (alive.current) setPage({ body: result.body, offset, selected: 0 });
      } catch (error) {
        if (alive.current && !controller.signal.aborted)
          setCode(
            error instanceof LocalDictionaryReadError
              ? error.code
              : "read-failed",
          );
      } finally {
        if (work.current === controller) work.current = undefined;
        if (alive.current) setPending(false);
      }
    },
    [
      options.port,
      options.installationId,
      options.revision,
      query,
      page.body.total,
    ],
  );
  return {
    data: {
      ...page,
      pending,
      code,
      document: page.body.documents[page.selected],
    },
    actions: {
      select: (selected: number) => {
        if (
          !pending &&
          Number.isInteger(selected) &&
          selected >= 0 &&
          selected < page.body.documents.length
        )
          setPage((p) => ({ ...p, selected }));
      },
      next: () =>
        page.body.nextOffset !== undefined &&
        void loadPage(page.body.nextOffset),
      previous: () =>
        void loadPage(
          Math.max(0, page.offset - LOCAL_DICTIONARY_LIMITS.pageSize),
        ),
      retry: () => void loadPage(page.offset),
    },
  };
}
