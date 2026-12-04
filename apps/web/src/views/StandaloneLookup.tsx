import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  createCachedDictionaryReader,
  observeDictionaryLookup,
  prepareStandaloneLookup,
  STANDALONE_LOOKUP_MAX_CHARACTERS,
  useCacheAdmission,
  type DictionaryLookupOwner,
  type DictionaryLookupState,
} from "@lumoralingo/shared";
import { createLinkedDictionaryReader } from "@lumoralingo/shared/local-dictionaries/reader";
import { authFetch } from "../api/auth";
import DictionaryResults from "../components/aui/DictionaryResults";
import { DeviceDictionaryBody } from "../components/Dictionary/DeviceDictionaryBody";
import AppTopNav from "../components/layout/AppTopNav";
import { BackIconButton } from "../components/ui/BackIconButton";
import { useGlobalState } from "../context/GlobalContext";
import { getWebClientCache } from "../lib/webClientCache";

const HISTORY_LIMIT = 20;
const secondaryButton =
  "rounded-lg border border-border-default px-3 py-2 text-sm hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring";

function readHistory(key: string | null): string[] {
  if (!key) return [];
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return Array.isArray(value)
      ? value
          .filter(
            (term): term is string =>
              typeof term === "string" && prepareStandaloneLookup(term).ok,
          )
          .slice(0, HISTORY_LIMIT)
      : [];
  } catch {
    return [];
  }
}

export default function StandaloneLookup() {
  const { scope, epoch } = useCacheAdmission(getWebClientCache());
  return <LookupPage key={epoch} scope={scope} />;
}

function LookupPage({ scope }: { scope: string | null }) {
  const { t, formatter } = useI18n();
  const navigate = useNavigate();
  const { state }: { state: { fromHome?: boolean } | null } = useLocation();
  const goHome = () => {
    if (state?.fromHome === true) {
      navigate(-1);
    } else {
      navigate("/nav", { replace: true });
    }
  };
  // Match the account storage cleanup convention. This stores only deliberate
  // standalone search terms, never dictionary data or Reading selections.
  const historyKey = scope
    ? `lumoralingo:standalone-lookup:v1::${encodeURIComponent(scope)}`
    : null;
  const cache = getWebClientCache();
  const [history, setHistory] = useState(() => readHistory(historyKey));
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState<{ text: string; id: number } | null>(
    null,
  );
  const nextSearchId = useRef(0);
  const [validation, setValidation] = useState<"empty" | "too-long" | null>(
    null,
  );
  const lookUp = (term: string) => {
    const input = prepareStandaloneLookup(term);
    if (!input.ok) {
      setValidation(input.code);
      return;
    }
    setValidation(null);
    setDraft(input.text);
    setSearch({ text: input.text, id: ++nextSearchId.current });
    if (!historyKey || cache.getScope() !== scope) return;
    const next = [
      input.text,
      ...history.filter((item) => item !== input.text),
    ].slice(0, HISTORY_LIMIT);
    setHistory(next);
    try {
      localStorage.setItem(historyKey, JSON.stringify(next));
    } catch {
      // Lookup still works when local storage is unavailable.
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    lookUp(draft);
  };

  return (
    <div className="flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary lg:bg-surface-desktopCanvas">
      <AppTopNav activeTab="home" />
      <main className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col gap-4 px-5 py-6 pb-20 lg:px-10 lg:pb-6">
        <div className="flex shrink-0 items-center gap-3">
          <BackIconButton
            label={t("navigation:actions.goHome")}
            onClick={goHome}
          />
          <h1 className="font-serif text-2xl font-bold">
            {t("dictionary:lookup.title")}
          </h1>
        </div>
        <form onSubmit={submit} className="shrink-0 space-y-2">
          <div className="flex gap-2">
            <input
              dir="auto"
              type="search"
              aria-label={t("dictionary:lookup.open")}
              aria-invalid={Boolean(validation)}
              aria-describedby={validation ? "lookup-input-error" : undefined}
              placeholder={t("dictionary:result.searchPlaceholder")}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setValidation(null);
              }}
              className="min-w-0 flex-1 rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            />
            <button
              type="submit"
              className="rounded-lg bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              {t("common:actions.search")}
            </button>
          </div>
          {validation ? (
            <p
              id="lookup-input-error"
              role="alert"
              className="text-sm text-status-error-fg"
            >
              {validation === "empty"
                ? t("dictionary:lookup.empty")
                : t("dictionary:lookup.tooLong", {
                    limit: formatter.formatNumber(
                      STANDALONE_LOOKUP_MAX_CHARACTERS,
                    ),
                  })}
            </p>
          ) : null}
        </form>
        {history.length > 0 ? (
          <details className="shrink-0 text-sm">
            <summary className="w-fit cursor-pointer rounded px-1 text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
              {t("dictionary:context.lookupHistory")}
            </summary>
            <ul className="mt-2 flex max-h-24 flex-wrap gap-2 overflow-auto p-1">
              {history.map((term) => (
                <li key={term} className="min-w-0 max-w-full">
                  <button
                    dir="auto"
                    type="button"
                    className={`${secondaryButton} max-w-full truncate`}
                    onClick={() => lookUp(term)}
                  >
                    {term}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {search ? (
          <LookupResult
            key={search.id}
            word={search.text}
            onLookup={lookUp}
            onClose={() => setSearch(null)}
          />
        ) : null}
      </main>
    </div>
  );
}

function LookupResult({
  word,
  onLookup,
  onClose,
}: {
  word: string;
  onLookup: (word: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const {
    state: { settings },
  } = useGlobalState();
  const sourceIds =
    settings.enabledDictionarySourceSelectionExplicit ||
    settings.enabledDictionarySourceIds.length
      ? settings.enabledDictionarySourceIds
      : undefined;
  const { explanationLocale } = settings;
  const port = window.lumoraDesktop?.localDictionaries;
  const owner = useRef<DictionaryLookupOwner | null>(null);
  const [scrollOffsets] = useState(() => new Map<string, number>());
  const [{ data, pending }, setResult] = useState<DictionaryLookupState>({
    data: null,
    pending: true,
  });
  const [sourceId, setSourceId] = useState<string>();
  useEffect(() => {
    const remote = createCachedDictionaryReader(getWebClientCache(), authFetch);
    const request = observeDictionaryLookup({
      reader: port?.available
        ? createLinkedDictionaryReader(port, remote)
        : remote,
      word,
      exactQuery: true,
      refreshOnLifecycle: false,
      sourceIds,
      explanationLocale,
      onChange: setResult,
      onScopeRetired: () => setResult({ data: null, pending: false }),
    });
    owner.current = request;
    return () => {
      request.dispose();
      owner.current = null;
    };
  }, [explanationLocale, port, sourceIds, word]);

  const matches = data?.sources.filter((source) => source.found) ?? [];
  const source =
    matches.find((match) => match.sourceId === sourceId) ?? matches[0];
  if (!source) {
    if (pending)
      return (
        <p role="status" className="text-sm text-text-secondary">
          {t("dictionary:status.lookingUp")}
        </p>
      );
    if (!data) return null;
    const failed =
      data.refreshFailed ||
      data.sources.some(
        (item) => item.status === "error" || item.status === "unavailable",
      );
    const unavailable =
      data.dictionaryState && data.dictionaryState !== "ready";
    return (
      <div className="space-y-2 text-sm text-text-secondary">
        <p role="status">
          {t(
            failed
              ? "dictionary:cache.readFailed"
              : unavailable
                ? "dictionary:unavailable.title"
                : "dictionary:lookup.noMatch",
          )}
        </p>
        {failed ? (
          <button
            type="button"
            className={secondaryButton}
            onClick={() => owner.current?.retry()}
          >
            {t("common:actions.retry")}
          </button>
        ) : unavailable ? (
          <Link
            className="underline"
            to={port?.available ? "/settings/device-dictionaries" : "/settings"}
          >
            {t("common:actions.openSettings")}
          </Link>
        ) : null}
      </div>
    );
  }

  return (
    <section
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-default bg-surface-card"
      aria-label={t("dictionary:result.title")}
    >
      {matches.length > 1 ? (
        <div className="flex shrink-0 flex-wrap gap-2 border-b border-border-default p-2">
          {matches.map((match) => (
            <button
              key={match.sourceId}
              type="button"
              aria-pressed={source === match}
              className={`${secondaryButton} aria-pressed:bg-surface-raised`}
              onClick={() => setSourceId(match.sourceId)}
            >
              {match.displayName}
            </button>
          ))}
        </div>
      ) : null}
      {source.source?.origin === "device" &&
      source.body?.kind === "html" &&
      source.revision ? (
        <DeviceDictionaryBody
          key={`${source.sourceId}:${source.revision}`}
          installationId={source.source.installationId}
          revision={source.revision}
          body={source.body}
          query={word}
          onLookupTerm={onLookup}
          onClose={onClose}
          scrollOffsets={scrollOffsets}
        />
      ) : (
        <div className="min-h-0 overflow-y-auto" key={source.sourceId}>
          <DictionaryResults
            word={word}
            source={source.displayName}
            entries={
              source.entries as ComponentProps<
                typeof DictionaryResults
              >["entries"]
            }
            onLookupTerm={onLookup}
          />
        </div>
      )}
    </section>
  );
}
