import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useI18n } from "@noquitlingo/i18n/react";
import { DEFAULT_LEARNING_LANGUAGE } from "@noquitlingo/language-core";
import {
  createCachedDictionaryReader,
  observeDictionaryLookup,
  prepareStandaloneLookup,
  STANDALONE_LOOKUP_MAX_CHARACTERS,
  useCacheAdmission,
  type DictionaryLookupState,
} from "@noquitlingo/shared";
import { createLinkedDictionaryReader } from "@noquitlingo/shared/local-dictionaries/reader";
import { authFetch } from "../api/auth";
import DictionaryResults from "../components/aui/DictionaryResults";
import { DeviceDictionaryBody } from "../components/Dictionary/DeviceDictionaryBody";
import { DictionarySourceTabs } from "../components/Dictionary/DictionarySourceTabs";
import AppTopNav from "../components/layout/AppTopNav";
import { BackIconButton } from "../components/ui/BackIconButton";
import { useGlobalState } from "../context/GlobalContext";
import { getWebClientCache } from "../lib/webClientCache";

export default function StandaloneLookup() {
  const { epoch } = useCacheAdmission(getWebClientCache());
  return <LookupPage key={epoch} />;
}

function LookupPage() {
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
  const {
    state: { settings },
  } = useGlobalState();
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState<{
    text: string;
    id: number;
    learningLanguage: string;
  } | null>(null);
  const nextSearchId = useRef(0);
  const [validation, setValidation] = useState<"empty" | "too-long" | null>(
    null,
  );
  const lookUp = (
    term: string,
    learningLanguage: string = settings.learningLanguage ??
      DEFAULT_LEARNING_LANGUAGE,
  ) => {
    const input = prepareStandaloneLookup(term);
    if (!input.ok) {
      setValidation(input.code);
      return;
    }
    setValidation(null);
    setDraft(input.text);
    setSearch({
      text: input.text,
      id: ++nextSearchId.current,
      learningLanguage,
    });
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
        {search ? (
          <LookupResult
            key={search.id}
            word={search.text}
            learningLanguage={search.learningLanguage}
            onLookup={(word) => lookUp(word, search.learningLanguage)}
            onClose={() => setSearch(null)}
          />
        ) : null}
      </main>
    </div>
  );
}

function lookupReadFailed(data: DictionaryLookupState["data"]) {
  return (
    data?.refreshFailed ||
    data?.sources.some(
      (item) => item.status === "error" || item.status === "unavailable",
    )
  );
}

function LookupResult({
  word,
  learningLanguage,
  onLookup,
  onClose,
}: {
  word: string;
  learningLanguage: string;
  onLookup: (word: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const {
    state: { settings },
  } = useGlobalState();
  const sourceIds =
    learningLanguage === "en" &&
    (settings.enabledDictionarySourceSelectionExplicit ||
      settings.enabledDictionarySourceIds.length)
      ? settings.enabledDictionarySourceIds
      : undefined;
  const { explanationLocale } = settings;
  const port = window.noQuitLingoDesktop?.localDictionaries;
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
      learningLanguage,
      exactQuery: true,
      refreshOnLifecycle: false,
      sourceIds,
      explanationLocale,
      onChange: setResult,
      onScopeRetired: () => setResult({ data: null, pending: false }),
    });
    return () => request.dispose();
  }, [explanationLocale, learningLanguage, port, sourceIds, word]);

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
    // The existing Search action already repeats a failed lookup.
    if (!data || lookupReadFailed(data)) return null;
    const unavailable =
      data.dictionaryState && data.dictionaryState !== "ready";
    return (
      <div className="space-y-2 text-sm text-text-secondary">
        <p role="status">
          {t(
            unavailable
              ? "dictionary:unavailable.title"
              : "dictionary:lookup.noMatch",
          )}
        </p>
        {unavailable ? (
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

  const { source: sourceRef, body, revision } = source;
  const htmlActive =
    sourceRef?.origin === "device" && body?.kind === "html" && !!revision;
  const showSourceTabs = matches.length > 1;
  return (
    <section
      className={`flex min-h-0 flex-col overflow-clip rounded-2xl border border-border-default bg-surface-canvas ${htmlActive ? "flex-1" : ""}`}
      aria-label={t("dictionary:result.title")}
    >
      {showSourceTabs && (
        <DictionarySourceTabs
          tabs={matches.map((match) => ({
            key: match.sourceId,
            label: match.displayName,
          }))}
          activeTab={source.sourceId}
          onSelect={setSourceId}
        />
      )}
      {htmlActive ? (
        <DeviceDictionaryBody
          key={`${source.sourceId}:${revision}`}
          installationId={sourceRef.installationId}
          revision={revision}
          body={body}
          query={word}
          onLookupTerm={onLookup}
          onClose={onClose}
          scrollOffsets={scrollOffsets}
        />
      ) : (
        <div
          className={`custom-scrollbar min-h-0 overflow-y-auto overscroll-y-contain p-4 [scrollbar-gutter:stable] ${showSourceTabs ? "mt-2" : ""}`}
          key={source.sourceId}
        >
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
