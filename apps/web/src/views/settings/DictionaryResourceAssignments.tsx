import { useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { useDictionaryResourceAssignments } from "@noquitlingo/shared/local-dictionaries/view-model";
import type {
  DictionaryResourceAssignment,
  LocalDictionaryPort,
} from "@noquitlingo/shared/local-dictionaries";
import { Button } from "../../components/ui";

export function DictionaryResourceAssignments({
  port,
  installationId,
}: {
  port: LocalDictionaryPort;
  installationId: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <section className="space-y-3 border-t border-border-subtle pt-3">
      <Button
        type="button"
        size="sm"
        variant="secondary"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        {t("dictionary:linked.resources.title")}
      </Button>
      {open && (
        <ResourceEditor
          key={installationId}
          port={port}
          installationId={installationId}
        />
      )}
    </section>
  );
}
function ResourceEditor({
  port,
  installationId,
}: {
  port: LocalDictionaryPort;
  installationId: string;
}) {
  const { t } = useI18n();
  const model = useDictionaryResourceAssignments(port, installationId);
  const directory = model.location.directory;
  const inherited = (entry: DictionaryResourceAssignment) =>
    !model.selected(entry) &&
    model.draft.some(
      (a) =>
        a.kind === "directory" &&
        (a.path === "" || entry.path.startsWith(a.path + "/")),
    );
  const choice = (entry: DictionaryResourceAssignment, label: string) => (
    <label className="flex min-w-0 flex-1 items-center gap-2 text-sm text-text-primary">
      <input
        type="checkbox"
        checked={model.selected(entry) || inherited(entry)}
        disabled={model.busy || inherited(entry)}
        onChange={() => model.toggle(entry)}
        className="h-4 w-4 shrink-0 accent-action-primary-bg"
      />
      <span dir="auto" className="break-all">
        {label}
      </span>
    </label>
  );
  return (
    <div className="space-y-3">
      <p className="text-xs text-text-secondary">
        {t("dictionary:linked.resources.hint")}
      </p>
      <div className="flex flex-wrap gap-2">
        {model.draft.map((entry) => (
          <button
            key={entry.kind + ":" + entry.path}
            type="button"
            disabled={model.busy}
            aria-label={t("dictionary:linked.resources.unassign", {
              name: entry.path || "/",
            })}
            onClick={() => model.toggle(entry)}
            className="rounded border border-border-subtle px-2 py-1 text-xs text-text-primary"
          >
            <span dir="auto">
              {entry.path || t("dictionary:linked.resources.folderScope")}
              {entry.kind === "directory" && entry.path ? "/" : ""}
            </span>{" "}
            ×
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2">
        {directory && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={model.busy}
            onClick={() =>
              model.browse(
                directory.includes("/")
                  ? directory.slice(0, directory.lastIndexOf("/"))
                  : "",
              )
            }
          >
            {t("common:actions.back")}
          </Button>
        )}
        <code dir="ltr" className="min-w-0 break-all text-xs text-text-muted">
          {directory || "/"}
        </code>
      </div>
      {choice(
        { kind: "directory", path: directory },
        t("dictionary:linked.resources.folderScope"),
      )}
      <div
        className="max-h-64 space-y-2 overflow-y-auto rounded border border-border-subtle p-2"
        aria-busy={model.busy}
      >
        {model.data?.entries.map((entry) => (
          <div
            key={entry.kind + ":" + entry.path}
            className="flex items-center gap-2"
          >
            {choice(
              entry,
              entry.path.slice(directory ? directory.length + 1 : 0) +
                (entry.kind === "directory" ? "/" : ""),
            )}
            {entry.kind === "directory" && (
              <button
                type="button"
                disabled={model.busy}
                aria-label={t("dictionary:linked.resources.browse", {
                  name: entry.path,
                })}
                onClick={() => model.browse(entry.path)}
                className="rounded px-3 py-2 text-text-primary rtl:rotate-180"
              >
                ›
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {model.location.offset > 0 && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={model.busy}
            onClick={() =>
              model.browse(directory, Math.max(0, model.location.offset - 128))
            }
          >
            {t("dictionary:linked.resources.previous")}
          </Button>
        )}
        {model.data?.nextOffset !== undefined && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={model.busy}
            onClick={() => model.browse(directory, model.data!.nextOffset)}
          >
            {t("dictionary:linked.resources.next")}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          disabled={model.busy || !model.data || !!model.error}
          onClick={() => void model.save()}
        >
          {t("common:actions.save")}
        </Button>
      </div>
      {model.selectionLimited && (
        <p role="alert" className="text-xs text-status-error-fg">
          {t("dictionary:linked.resources.limit")}
        </p>
      )}
      {model.error && (
        <p role="alert" className="text-xs text-status-error-fg">
          {t(
            model.error === "source-changed"
              ? "dictionary:linked.changed"
              : "dictionary:linked.error",
          )}
        </p>
      )}
      {model.saved && (
        <p role="status" className="text-xs text-text-secondary">
          {t("dictionary:linked.resources.saved")}
        </p>
      )}
    </div>
  );
}
