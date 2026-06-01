import { useMemo } from "react";
import { useGlobalState } from "../../../context/GlobalContext";

const OPTIONS = [
  { value: "basic", label: "Basic", shortLabel: "B", hint: "Hard Only" },
  { value: "core", label: "Core", shortLabel: "C", hint: "Hard + Medium" },
  { value: "full", label: "Full", shortLabel: "F", hint: "All" },
] as const;

export default function CollocationDifficultySwitch({
  compact = false,
  abbreviated = false,
  toolbar = false,
}: {
  compact?: boolean;
  abbreviated?: boolean;
  toolbar?: boolean;
}) {
  const {
    state: { settings },
    actions: { updateSetting },
  } = useGlobalState();

  const selected = useMemo(
    () => settings.collocationDisplayLevel || "core",
    [settings.collocationDisplayLevel],
  );

  return (
    <div
      className={`inline-flex max-w-full items-center border bg-surface-card ${
        compact
          ? toolbar
            ? "h-7 gap-0.5 rounded-md border-border p-0.5"
            : "gap-0.5 rounded-xl border-border-default p-0.5"
          : "gap-1.5 rounded-xl border-border-default p-1"
      }`}
      title="Global collocation complexity level"
    >
      {OPTIONS.map((opt) => {
        const isActive = selected === opt.value;
        const label = abbreviated ? opt.shortLabel : opt.label;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => updateSetting("collocationDisplayLevel", opt.value)}
            className={`${
              toolbar
                ? "h-6 rounded px-2 text-[10px] font-medium"
                : "rounded-lg px-1.5 sm:px-2 py-1 text-[9px] sm:text-[10px] font-bold uppercase tracking-wide sm:tracking-wider"
            } transition-all ${
              isActive
                ? "bg-action-primary-bg/20 text-action-primary-bg border border-action-primary-bg/40"
                : "border border-transparent text-text-muted hover:bg-surface-raised hover:text-text-primary"
            }`}
            title={`${opt.label} (${opt.hint})`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
