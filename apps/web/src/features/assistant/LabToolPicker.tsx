import { memo, useId } from "react";
import { Check, ChevronDown, Search, SlidersHorizontal } from "lucide-react";
import {
  useLabToolPicker,
  type LabToolPickerProps,
} from "@noquitlingo/shared/assistant";
import { Button, Input } from "../../components/ui";

export const LabToolPicker = memo(function LabToolPicker(
  props: LabToolPickerProps,
) {
  const p = useLabToolPicker(props);
  const id = useId();
  return (
    <section className="rounded-xl border border-border-default bg-surface-card">
      <button
        type="button"
        data-testid="assistant-tool-picker"
        aria-expanded={p.open}
        aria-controls={p.open ? id : undefined}
        onClick={p.toggleOpen}
        className="flex min-h-12 w-full items-center gap-3 rounded-xl px-4 py-2 text-start font-semibold text-text-primary hover:bg-action-ghost-bgHover focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50"
      >
        <SlidersHorizontal
          size={18}
          aria-hidden="true"
          className="text-text-secondary"
        />
        <span className="flex-1">{p.summary}</span>
        <ChevronDown
          size={16}
          aria-hidden="true"
          className={p.open ? "rotate-180" : ""}
        />
      </button>
      {p.open && (
        <div id={id} className="space-y-3 border-t border-border-subtle p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="search"
              autoComplete="off"
              spellCheck={false}
              icon={Search}
              aria-label={p.searchLabel}
              placeholder={p.searchLabel}
              className="min-w-0 basis-48"
              value={p.query}
              onChange={(e) => p.setQuery(e.target.value)}
            />
            {p.editable && (
              <div className="flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={p.selectAll}
                  disabled={p.allSelected}
                >
                  {p.selectAllLabel}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={p.selectNone}
                  disabled={p.noneSelected}
                >
                  {p.selectNoneLabel}
                </Button>
              </div>
            )}
            {p.filtering && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => p.setQuery("")}
              >
                {p.clearLabel}
              </Button>
            )}
          </div>
          <div className="space-y-4">
            {p.groups.map(({ label, tools }) => (
              <fieldset key={label} className="min-w-0">
                <legend className="mb-2 text-sm font-semibold text-text-primary">
                  {label}{" "}
                  <span className="font-normal text-text-secondary">
                    ({tools.length})
                  </span>
                </legend>
                <div className="grid gap-x-4 border-t border-border-subtle [grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr))]">
                  {tools.map(({ name, title, hint, checked }) => (
                    <label
                      key={name}
                      className={`flex min-h-12 min-w-0 items-center gap-3 border-b border-border-subtle px-2 py-2.5 ${p.editable ? "cursor-pointer hover:bg-action-ghost-bgHover focus-within:bg-surface-subtle" : ""}`}
                    >
                      <input
                        type="checkbox"
                        className="peer sr-only forced-colors:not-sr-only"
                        data-testid={`assistant-tool-${name}`}
                        aria-label={title}
                        aria-describedby={`${id}-${name}-id ${id}-${name}-hint`}
                        checked={checked}
                        disabled={!p.editable}
                        onChange={() => p.toggle(name)}
                      />
                      <span
                        aria-hidden="true"
                        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border peer-focus-visible:ring-2 peer-focus-visible:ring-text-primary peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-surface-card forced-colors:hidden peer-disabled:opacity-60 ${checked ? "border-action-primary-bg bg-action-primary-bg text-action-primary-fg" : "border-text-muted bg-surface-card"}`}
                      >
                        {checked && <Check size={15} strokeWidth={3} />}
                      </span>
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-baseline gap-x-2">
                          <span className="text-sm font-semibold text-text-primary">
                            {title}
                          </span>
                          <code
                            id={`${id}-${name}-id`}
                            className="break-all text-xs text-text-muted"
                          >
                            {name}
                          </code>
                        </span>
                        <span
                          id={`${id}-${name}-hint`}
                          className="block text-xs leading-relaxed text-text-secondary"
                        >
                          {hint}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
          {!p.groups.length && (
            <p role="status" className="text-sm text-text-secondary">
              {p.emptyText}
            </p>
          )}
          <p className="text-xs leading-relaxed text-text-secondary">
            {p.footer}
          </p>
        </div>
      )}
    </section>
  );
});
