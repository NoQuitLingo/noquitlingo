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
  const [page, setPage] = useState({
    body: options.body,
    offset: 0,
    selected: 0,
  });
  const query =
    page.body.lookupQuery ?? options.body.lookupQuery ?? options.query;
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
    async (
      offset: number,
      linkTarget?: string,
    ): Promise<LocalDictionaryErrorCode | "not-found" | undefined> => {
      if (
        !options.port ||
        work.current ||
        offset < 0 ||
        (linkTarget === undefined && offset >= page.body.total)
      )
        return;
      const requestedQuery = linkTarget ?? query;
      const controller = new AbortController();
      work.current = controller;
      setPending(true);
      if (linkTarget === undefined) setCode(undefined);
      try {
        const result = await requestLocalDictionary<DeviceLookupResult>(
          options.port,
          {
            operation: "lookup",
            installationId: options.installationId,
            query: requestedQuery,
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
        if (!alive.current) return;
        if (linkTarget !== undefined && result.status === "not-found")
          return "not-found";
        if (
          result.status !== "found" ||
          result.body.documents.length > LOCAL_DICTIONARY_LIMITS.pageSize ||
          !result.body.documents.length
        )
          throw new LocalDictionaryReadError("read-failed");
        setPage({
          body: { ...result.body, lookupQuery: requestedQuery },
          offset,
          selected: 0,
        });
        setCode(undefined);
      } catch (error) {
        if (!alive.current || controller.signal.aborted) return;
        const failure =
          error instanceof LocalDictionaryReadError
            ? error.code
            : "read-failed";
        if (linkTarget !== undefined)
          return failure === "cancelled" ? undefined : failure;
        setCode(failure);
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
      // Publisher links stay in this source. A miss leaves the current page intact.
      followLink: (term: string) => loadPage(0, term),
    },
  };
}
