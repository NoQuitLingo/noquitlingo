import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  DeviceDocument,
  LocalDictionaryErrorCode,
  LocalDictionaryPort,
} from "../localDictionaries/types";
import {
  dictionaryRequestId,
  LocalDictionaryReadError,
  readDeviceCatalog,
  requestLocalDictionary,
} from "../localDictionaries/reader";
import { prepareDictionaryDocument } from "../localDictionaries/presentation/prepare";
import {
  safeExternalLink,
  type DictionaryLink,
  type DictionaryPresentationSession,
  type ResolvedDictionaryTheme,
} from "../localDictionaries/presentation/policy";
import {
  validPresentationSession,
  validateDictionaryViewerEvent,
} from "../localDictionaries/presentation/page";

const controlledCode = (error: unknown): LocalDictionaryErrorCode =>
  error instanceof LocalDictionaryReadError
    ? error.code
    : error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "limit-exceeded"
      ? "limit-exceeded"
      : "read-failed";
export type DictionaryViewerCommand = DictionaryPresentationSession &
  (
    | { type: "theme"; css: string; preserveColors: boolean }
    | { type: "audio"; url: string }
  );
interface Owner {
  port: LocalDictionaryPort;
  retired: boolean;
  controller: AbortController;
  session?: DictionaryPresentationSession;
}
/** Pure view model. No HTML enters the app DOM; only a host-issued document URL
 * reaches the platform-specific viewer. Cleanup fences every async continuation. */
export function useDictionaryPresentation(options: {
  port?: LocalDictionaryPort;
  installationId: string;
  revision: string;
  documentId?: string;
  theme: ResolvedDictionaryTheme;
  onEntry?: (word: string) => void;
  onClose?: () => void;
  onScroll?: (offset: number) => void;
  sendCommand?: (command: DictionaryViewerCommand) => void;
}) {
  const { port, installationId, revision, documentId } = options;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    pending: boolean;
    session?: DictionaryPresentationSession;
    url?: string;
    code?: LocalDictionaryErrorCode;
    warnings: string[];
  }>({ pending: Boolean(documentId), warnings: [] });
  const [externalLink, setExternalLink] = useState<string>();
  const owner = useRef<Owner | undefined>(undefined);
  const committed = useRef(options);
  useLayoutEffect(() => {
    committed.current = options;
  });
  const retire = useCallback((a: Owner) => {
    if (a.retired) return;
    a.retired = true;
    a.controller.abort();
    if (a.session)
      void a.port
        .request({
          operation: "presentation-close",
          presentationId: a.session.presentationId,
          capability: a.session.capability,
        })
        .catch(() => undefined);
    if (owner.current === a) owner.current = undefined;
  }, []);
  useEffect(() => {
    setExternalLink(undefined);
    setState({ pending: Boolean(documentId), warnings: [] });
    if (!port || !documentId) {
      if (documentId)
        setState({ pending: false, warnings: [], code: "unsupported" });
      return;
    }
    const a: Owner = {
      port,
      retired: false,
      controller: new AbortController(),
    };
    owner.current = a;
    const request = <T>(r: Parameters<typeof requestLocalDictionary>[1]) =>
      requestLocalDictionary<T>(port, r, a.controller.signal);
    const applyTheme = async () => {
      if (!a.session || a.retired) return;
      const session = a.session;
      try {
        const result = await request<{ css: string; preserveColors: boolean }>({
          operation: "presentation-theme",
          ...sessionFields(session),
          theme: committed.current.theme,
        });
        if (
          !a.retired &&
          a.session === session &&
          typeof result.css === "string" &&
          result.css.length <= 4096
        )
          committed.current.sendCommand?.({
            ...session,
            type: "theme",
            ...result,
          });
      } catch (error) {
        if (!a.retired) {
          setState({
            pending: false,
            warnings: [],
            code: controlledCode(error),
          });
          retire(a);
        }
      }
    };
    let checking = false;
    let dirty = false;
    const check = () => {
      if (a.retired) return;
      if (checking) {
        dirty = true;
        return;
      }
      checking = true;
      void readDeviceCatalog(port, a.controller.signal)
        .then(async (catalog) => {
          if (a.retired) return;
          const source = catalog.sources.find(
            (s) => s.installationId === installationId,
          );
          if (
            !source?.enabled ||
            source.revision !== revision ||
            source.status !== "ready"
          ) {
            setState({
              pending: false,
              warnings: [],
              code: source?.code ?? "source-changed",
            });
            retire(a);
          } else await applyTheme();
        })
        .catch((error) => {
          if (!a.retired) {
            setState({
              pending: false,
              warnings: [],
              code: controlledCode(error),
            });
            retire(a);
          }
        })
        .finally(() => {
          checking = false;
          if (dirty) {
            dirty = false;
            check();
          }
        });
    };
    const unsubscribe = port.subscribe(check);
    void (async () => {
      const requestId = dictionaryRequestId();
      const cancel = () => {
        void port
          .request({ operation: "cancel", requestId })
          .catch(() => undefined);
      };
      a.controller.signal.addEventListener("abort", cancel, { once: true });
      let response;
      try {
        response = await port.request({
          operation: "presentation-begin",
          installationId,
          revision,
          documentId,
          requestId,
        });
      } finally {
        a.controller.signal.removeEventListener("abort", cancel);
      }
      if (response.status !== "ok")
        throw new LocalDictionaryReadError(response.code);
      const session = response.data as DictionaryPresentationSession;
      if (!validPresentationSession(session))
        throw new LocalDictionaryReadError("invalid-request");
      // Even a late successful begin must be closed after unmount/cancellation.
      a.session = session;
      if (a.retired) {
        void port
          .request({
            operation: "presentation-close",
            ...sessionFields(session),
          })
          .catch(() => undefined);
        return;
      }
      const doc = await request<DeviceDocument>({
        operation: "document",
        installationId,
        revision,
        documentId,
        requestId: dictionaryRequestId(),
      });
      if (
        doc.installationId !== installationId ||
        doc.revision !== revision ||
        doc.documentId !== documentId ||
        typeof doc.text !== "string" ||
        !Array.isArray(doc.stylesheets)
      )
        throw new LocalDictionaryReadError("source-changed");
      const prepared = await prepareDictionaryDocument({
        text: doc.text,
        assetBase: session.assetBase,
        stylesheets: doc.stylesheets,
        stylesheet: async (path) => {
          const result = await request<{ stylesheet?: string }>({
            operation: "presentation-stylesheet",
            ...sessionFields(session),
            path,
            requestId: dictionaryRequestId(),
          });
          return result.stylesheet;
        },
      });
      if (a.retired) return;
      const result = await request<{ url: string }>({
        operation: "presentation-publish",
        ...sessionFields(session),
        prepared,
        theme: committed.current.theme,
        requestId: dictionaryRequestId(),
      });
      if (result.url !== session.assetBase.slice(0, -6) + "document")
        throw new LocalDictionaryReadError("invalid-request");
      if (!a.retired)
        setState({
          pending: true,
          session,
          url: result.url,
          warnings: prepared.warnings,
        });
      // A theme can change during publication. This updates the mounted bridge,
      // never the MDX body, index, or scroll state.
    })().catch((error) => {
      if (!a.retired) {
        setState({ pending: false, warnings: [], code: controlledCode(error) });
        retire(a);
      }
    });
    return () => {
      unsubscribe();
      retire(a);
    };
  }, [port, installationId, revision, documentId, attempt, retire]);
  const themeKey = JSON.stringify(options.theme);
  useEffect(() => {
    const a = owner.current;
    if (!a?.session || a.retired || !state.url) return;
    const session = a.session;
    void requestLocalDictionary<{ css: string; preserveColors: boolean }>(
      a.port,
      {
        operation: "presentation-theme",
        ...sessionFields(session),
        theme: options.theme,
      },
      a.controller.signal,
    )
      .then((result) => {
        if (
          !a.retired &&
          typeof result.css === "string" &&
          result.css.length <= 4096
        )
          committed.current.sendCommand?.({
            ...session,
            type: "theme",
            ...result,
          });
      })
      .catch(() => undefined);
    // themeKey represents the resolved scalar values, not callback identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeKey, state.url]);
  const event = useCallback(
    (raw: unknown) => {
      const a = owner.current;
      if (!a?.session || a.retired) return;
      const session = a.session;
      const value = validateDictionaryViewerEvent(raw, session);
      if (!value) return;
      if (value.type === "close" || value.type === "retired") {
        // Native background retirement invalidates the viewer, not its source.
        // Dismiss it; catalog checks still report actual source changes.
        setState({ pending: false, warnings: [] });
        setExternalLink(undefined);
        retire(a);
        committed.current.onClose?.();
      } else if (value.type === "scroll")
        committed.current.onScroll?.(value.value as number);
      else if (value.type === "ready") {
        setState((previous) => ({ ...previous, pending: false }));
        // The iframe may not have listened to an earlier theme command.
        void requestLocalDictionary<{ css: string; preserveColors: boolean }>(
          a.port,
          {
            operation: "presentation-theme",
            ...sessionFields(session),
            theme: committed.current.theme,
          },
          a.controller.signal,
        )
          .then((result) => {
            if (!a.retired)
              committed.current.sendCommand?.({
                ...session,
                type: "theme",
                ...result,
              });
          })
          .catch(() => undefined);
      } else if (
        value.type === "asset-error" ||
        value.type === "media-error" ||
        value.type === "style-error"
      ) {
        const warning =
          value.type === "style-error"
            ? "styles-limited"
            : "assets-unavailable";
        setState((previous) => ({
          ...previous,
          warnings: [...new Set([...previous.warnings, warning])],
        }));
      } else if (value.type === "action") {
        void requestLocalDictionary<{
          link: DictionaryLink;
          audioUrl?: string;
        }>(
          a.port,
          {
            operation: "presentation-action",
            ...sessionFields(session),
            linkId: value.value as string,
          },
          a.controller.signal,
        )
          .then((result) => {
            if (a.retired || result.link.id !== value.value) return;
            if (result.link.kind === "entry") {
              retire(a);
              committed.current.onEntry?.(result.link.word);
            } else if (
              result.link.kind === "external" &&
              safeExternalLink(result.link.url) === result.link.url
            )
              setExternalLink(result.link.url);
            else if (
              result.link.kind === "audio" &&
              result.audioUrl === session.assetBase + result.link.assetId
            )
              committed.current.sendCommand?.({
                ...session,
                type: "audio",
                url: result.audioUrl,
              });
            // Android owns audio natively and deliberately returns no audio URL.
          })
          .catch(() => {
            if (!a.retired)
              setState((previous) => ({
                ...previous,
                warnings: [
                  ...new Set([...previous.warnings, "assets-unavailable"]),
                ],
              }));
          });
      }
    },
    [retire],
  );
  const unavailable = useCallback(() => {
    const a = owner.current;
    if (a) retire(a);
    setState({ pending: false, warnings: [], code: "read-failed" });
  }, [retire]);
  return {
    data: { ...state, externalLink },
    actions: {
      event,
      unavailable,
      retry: () => setAttempt((x) => x + 1),
      dismissExternalLink: () => setExternalLink(undefined),
    },
  };
}
const sessionFields = (session: DictionaryPresentationSession) => ({
  presentationId: session.presentationId,
  capability: session.capability,
});
