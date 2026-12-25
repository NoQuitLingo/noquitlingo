import { useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import type { DictionaryHtmlBody } from "@noquitlingo/shared/local-dictionaries";
import { useDeviceDictionaryEntries } from "@noquitlingo/shared/local-dictionaries/entries-view-model";
import {
  useDictionaryPresentation,
  type DictionaryViewerCommand,
} from "@noquitlingo/shared/local-dictionaries/presentation-view-model";
import { useHelpDisclosure, type LookupOrigin } from "@noquitlingo/shared";
import { useWebTheme } from "../../theme/webThemeContext";
import { resolveDictionaryWebTheme } from "../../theme/dictionaryWebTheme";
import type { ResolvedDictionaryTheme } from "@noquitlingo/shared/local-dictionaries/presentation";
import { DictionaryHtmlView } from "./DictionaryHtmlView";
import { DictionaryRuntimeBody } from "./DictionaryRuntimeBody";
interface DeviceDictionaryBodyProps {
  installationId: string;
  revision: string;
  body: DictionaryHtmlBody;
  query: string;
  onLookupTerm?: (word: string, origin?: LookupOrigin) => void;
  onClose: () => void;
  scrollOffsets: Map<string, number>;
  onBeforeExpose?: (eventId: string) => Promise<boolean>;
  disclosureIdentity?: string;
  hidden?: boolean;
}
export function DeviceDictionaryBody(props: DeviceDictionaryBodyProps) {
  const { t } = useI18n();
  const { themeId, colorScheme } = useWebTheme();
  const [theme, setTheme] = useState<ResolvedDictionaryTheme>();
  useLayoutEffect(() => {
    try {
      setTheme(resolveDictionaryWebTheme({ themeId, colorScheme }));
    } catch {
      setTheme(undefined);
    }
  }, [themeId, colorScheme]);
  return theme ? (
    <ThemedDeviceDictionaryBody {...props} theme={theme} />
  ) : (
    <div role="status" className="p-4">
      <p>{t("dictionary:cache.readFailed")}</p>
      <button type="button" onClick={props.onClose}>
        {t("common:actions.close")}
      </button>
    </div>
  );
}
function ThemedDeviceDictionaryBody(
  props: DeviceDictionaryBodyProps & { theme: ResolvedDictionaryTheme },
) {
  const port = window.noQuitLingoDesktop?.localDictionaries;
  return port?.runtime?.available ? (
    <DictionaryRuntimeBody {...props} port={port} runtime={port.runtime} />
  ) : (
    <StaticDeviceDictionaryBody {...props} />
  );
}
function StaticDeviceDictionaryBody({
  installationId,
  revision,
  body,
  query,
  onLookupTerm,
  onClose,
  scrollOffsets,
  theme,
  onBeforeExpose,
  disclosureIdentity,
}: DeviceDictionaryBodyProps & { theme: ResolvedDictionaryTheme }) {
  const { t, formatter } = useI18n();
  const port = window.noQuitLingoDesktop?.localDictionaries;
  const entries = useDeviceDictionaryEntries({
    port,
    installationId,
    revision,
    body,
    query,
  });
  const commands = useRef<
    ((command: DictionaryViewerCommand) => void) | undefined
  >(undefined);
  const key = `${installationId}:${revision}:${entries.data.document?.documentId}`;
  const model = useDictionaryPresentation({
    port,
    installationId,
    revision,
    documentId: entries.data.document?.documentId,
    theme,
    onClose,
    onEntry: (word) =>
      onLookupTerm?.(word, {
        sourceTerm: query,
        relation: "dictionary-entry",
        dictionarySourceId: `device:${installationId}`,
      }),
    onScroll: (offset) => {
      if (!scrollOffsets.has(key) && scrollOffsets.size >= 32)
        scrollOffsets.delete(scrollOffsets.keys().next().value!);
      scrollOffsets.set(key, offset);
    },
    sendCommand: (command) => commands.current?.(command),
  });
  const disclosure = useHelpDisclosure({
    identity: JSON.stringify([
      disclosureIdentity,
      "dictionary",
      installationId,
      revision,
      entries.data.document?.documentId,
    ]),
    available: Boolean(model.data.url && model.data.session),
    onExpose: onBeforeExpose,
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-device-dictionary-body>
      {entries.data.body.total > 1 && (
        <div
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-default p-2"
          aria-label={t("dictionary:linked.entries")}
        >
          {entries.data.offset > 0 && (
            <button
              type="button"
              disabled={entries.data.pending}
              onClick={entries.actions.previous}
            >
              {t("dictionary:linked.previous")}
            </button>
          )}
          {entries.data.body.documents.map((doc, index) => (
            <button
              type="button"
              key={doc.documentId}
              disabled={entries.data.pending}
              aria-pressed={index === entries.data.selected}
              onClick={() => entries.actions.select(index)}
              className="rounded border border-border-default px-3 py-2 text-sm text-text-primary"
            >
              {formatter.formatNumber(entries.data.offset + index + 1)}
            </button>
          ))}
          {entries.data.body.nextOffset !== undefined && (
            <button
              type="button"
              disabled={entries.data.pending}
              onClick={entries.actions.next}
            >
              {t("dictionary:linked.next")}
            </button>
          )}
          <span className="text-xs text-text-muted">
            {t("dictionary:linked.entryCount", {
              countLabel: formatter.formatNumber(entries.data.body.total),
            })}
          </span>
        </div>
      )}
      {entries.data.code && (
        <div role="status" className="p-3 text-sm">
          <span>{t("dictionary:cache.readFailed")}</span>
          <button type="button" onClick={entries.actions.retry}>
            {t("common:actions.retry")}
          </button>
        </div>
      )}
      {model.data.warnings.includes("assets-unavailable") && (
        <p role="status" className="shrink-0 p-2 text-xs text-text-secondary">
          {t("dictionary:linked.displayWarning")}
        </p>
      )}
      {model.data.externalLink && (
        <div
          role="alertdialog"
          aria-label={t("dictionary:linked.externalTitle")}
          className="shrink-0 space-y-2 border border-border-default p-3"
        >
          <p>
            {t("dictionary:linked.externalConfirm", {
              host: new URL(model.data.externalLink).hostname,
            })}
          </p>
          <button
            type="button"
            onClick={() => {
              const url = model.data.externalLink;
              model.actions.dismissExternalLink();
              if (url) void window.noQuitLingoDesktop?.openExternal?.(url);
            }}
          >
            {t("dictionary:linked.openBrowser")}
          </button>
          <button type="button" onClick={model.actions.dismissExternalLink}>
            {t("common:actions.cancel")}
          </button>
        </div>
      )}
      {model.data.code && (
        <div role="status" className="p-4">
          <p>
            {t(
              model.data.code === "limit-exceeded"
                ? "dictionary:linked.limit"
                : model.data.code === "source-changed"
                  ? "dictionary:linked.changed"
                  : "dictionary:cache.readFailed",
            )}
          </p>
          <button type="button" onClick={model.actions.retry}>
            {t("common:actions.retry")}
          </button>
        </div>
      )}
      <div className="relative min-h-0 flex-1" aria-busy={model.data.pending}>
        {disclosure.allowed && model.data.url && model.data.session && (
          <DictionaryHtmlView
            key={model.data.session.presentationId}
            url={model.data.url}
            session={model.data.session}
            scrollOffset={scrollOffsets.get(key) ?? 0}
            onEvent={model.actions.event}
            commandRef={commands}
          />
        )}
        {(model.data.pending || (model.data.url && !disclosure.allowed)) && (
          <div
            role="status"
            className="absolute inset-0 flex items-center justify-center bg-surface-canvas p-4 text-sm text-text-muted"
          >
            {disclosure.failed ? (
              <div>
                <p>{t("dictionary:cache.readFailed")}</p>
                <button type="button" onClick={() => void disclosure.admit()}>
                  {t("common:actions.retry")}
                </button>
              </div>
            ) : (
              t("dictionary:status.preparing")
            )}
          </div>
        )}
      </div>
    </div>
  );
}
