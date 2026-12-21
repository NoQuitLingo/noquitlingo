import { useId, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Headphones, Wrench } from "lucide-react";
import {
  useLabEpisodes,
  type LabWorkbench,
  type Name,
} from "@lumoralingo/shared/assistant";
import { useI18n } from "@lumoralingo/i18n/react";
import { Button, Input, Select } from "../../components/ui";

function Panel({
  title,
  open,
  onToggle,
  kind,
  children,
}: {
  title: string;
  open: boolean;
  onToggle(): void;
  kind: "lesson" | "check";
  children: ReactNode;
}) {
  const id = useId(),
    Icon = kind === "lesson" ? Headphones : Wrench;
  return (
    <section className="rounded-xl border border-border-default bg-surface-card">
      <button
        type="button"
        data-testid={
          kind === "lesson"
            ? "assistant-choose-lesson"
            : "assistant-local-checks"
        }
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={onToggle}
        className="flex min-h-12 w-full items-center gap-3 rounded-xl px-4 py-2 text-start font-semibold hover:bg-action-ghost-bgHover focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <Icon size={18} aria-hidden="true" className="text-text-secondary" />
        <span className="flex-1">{title}</span>
        <ChevronDown
          size={16}
          aria-hidden="true"
          className={open ? "rotate-180" : ""}
        />
      </button>
      {open && (
        <div id={id} className="space-y-3 border-t border-border-subtle p-4">
          {children}
        </div>
      )}
    </section>
  );
}
function Episodes({ w }: { w: LabWorkbench }) {
  const { t } = useI18n();
  const e = useLabEpisodes();
  return (
    <div
      className="space-y-3"
      aria-label={t("settings:liveAssistant.lab.browse")}
    >
      <p className="text-sm text-text-secondary">
        {t("settings:liveAssistant.lab.requirements")}
      </p>
      <Select
        label={t("settings:liveAssistant.lab.browseFrom")}
        value={e.source}
        options={e.sources}
        onChange={(v) => e.selectSource(v.target.value)}
        disabled={w.busy}
      />
      {e.showsFailed && (
        <p className="text-sm text-text-secondary">
          {t("settings:liveAssistant.lab.showsFailed")}
        </p>
      )}
      {e.message && (
        <p role="status" className="text-sm text-text-secondary">
          {e.message}
        </p>
      )}
      {e.choices.length > 0 && (
        <ul className="divide-y divide-border-subtle">
          {e.choices.map((ep) => (
            <li key={ep.id}>
              <button
                type="button"
                aria-label={t("sources:library.a11y.openItem", {
                  title: ep.title,
                })}
                disabled={w.busy}
                onClick={() => void w.load(ep.id)}
                className="flex min-h-12 w-full items-center justify-between gap-3 rounded-md px-2 py-2 text-start hover:bg-action-ghost-bgHover disabled:opacity-50"
              >
                <span className="min-w-0">
                  <span className="block break-words font-semibold">
                    {ep.title}
                  </span>
                  <span className="block text-xs text-text-secondary">
                    {ep.subtitle}
                  </span>
                </span>
                <ChevronRight
                  size={16}
                  aria-hidden="true"
                  className="shrink-0"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {e.previous && (
          <Button
            size="sm"
            variant="secondary"
            disabled={w.busy}
            onClick={e.back}
          >
            {t("content:pdf.previousPage")}
          </Button>
        )}
        {e.more && (
          <Button
            size="sm"
            variant="secondary"
            disabled={w.busy}
            onClick={e.next}
          >
            {t("settings:liveAssistant.lab.more")}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={w.busy} onClick={e.refresh}>
          {e.failed || e.showsFailed
            ? t("common:actions.retry")
            : t("common:actions.refresh")}
        </Button>
      </div>
    </div>
  );
}
export function LabLessonChooser({ w }: { w: LabWorkbench }) {
  const { t } = useI18n();
  return (
    <Panel
      kind="lesson"
      title={
        w.view.lesson
          ? t("settings:liveAssistant.lab.change")
          : t("settings:liveAssistant.lab.browse")
      }
      open={w.chooser === "lesson"}
      onToggle={() => w.toggleChooser("lesson")}
    >
      <Episodes w={w} />
    </Panel>
  );
}

export function LabToolBench({ w }: { w: LabWorkbench }) {
  const { t } = useI18n();
  return (
    <Panel
      kind="check"
      title={t("settings:liveAssistant.lab.tryTool")}
      open={w.checks}
      onToggle={w.toggleChecks}
    >
      {w.lobby && (
        <p className="text-sm text-text-secondary">
          {t("settings:liveAssistant.lab.lobby")}
        </p>
      )}
      <Select
        label={w.toolLabel}
        value={w.name}
        options={w.checkTools}
        onChange={(e) => w.selectTool(e.target.value as Name)}
        disabled={w.busy}
      />
      <div className="flex flex-col items-stretch gap-3 rounded-lg border border-border-default p-3 [overflow-wrap:anywhere]">
        <p className="text-sm text-text-secondary">{w.description}</p>
        {w.inputHint && (
          <p className="text-sm text-text-primary">{w.inputHint}</p>
        )}
        {w.check.fields.map((f) =>
          f.kind === "choice" ? (
            <Select
              key={f.key}
              label={f.label}
              value={f.value}
              options={f.options}
              disabled={w.busy}
              onChange={(e) => w.changeField(f.key, e.target.value)}
            />
          ) : (
            <label key={f.key} className="block space-y-1 text-sm font-medium">
              {f.label}
              <Input
                type={f.kind === "date" ? "date" : "text"}
                inputMode={f.kind === "seconds" ? "decimal" : undefined}
                aria-label={f.label}
                maxLength={f.maxLength}
                placeholder={f.placeholder}
                value={f.value}
                disabled={w.busy}
                onChange={(e) => w.changeField(f.key, e.target.value)}
              />
            </label>
          ),
        )}
        {w.check.reason && (
          <p className="text-sm text-text-secondary">{w.check.reason}</p>
        )}
        {w.check.next === "episodes" && (
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => w.toggleChooser("check")}
            aria-expanded={w.chooser === "check"}
          >
            {t("settings:liveAssistant.lab.browseForTool")}
          </Button>
        )}
        {w.check.next === "back" && (
          <Button variant="secondary" className="self-start" onClick={w.back}>
            {t("settings:liveAssistant.lab.back")}
          </Button>
        )}
        {w.check.next === "find_highlight" && (
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => w.selectTool("find_highlight")}
          >
            {t("settings:liveAssistant.lab.findHighlights")}
          </Button>
        )}
        {w.chooser === "check" && <Episodes w={w} />}
        {!w.enabled && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">
            {t("settings:liveAssistant.lab.off")}
            <Button size="sm" variant="secondary" onClick={w.enable}>
              {t("settings:liveAssistant.lab.enable")}
            </Button>
          </div>
        )}
        <Button
          data-testid={`assistant-run-${w.name}`}
          className="!h-auto min-h-10 max-w-full self-start !whitespace-normal"
          disabled={!w.canRun}
          onClick={() => void w.run()}
        >
          {w.busy ? t("settings:wordbooks.working") : w.runLabel}
        </Button>
      </div>
      {w.result && (
        <div className="space-y-2 text-sm">
          <p role="status" className="break-words">
            <strong>{t("settings:liveAssistant.lab.result")} </strong>
            {w.result.text}
          </p>
          {w.result.canOpen && (
            <Button
              variant="secondary"
              onClick={() => w.selectTool("open_destination")}
            >
              {t("settings:liveAssistant.lab.chooseToOpen")}
            </Button>
          )}
        </div>
      )}
    </Panel>
  );
}
