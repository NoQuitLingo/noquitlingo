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
}: {
  compact?: boolean;
  abbreviated?: boolean;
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
      className={`inline-flex max-w-full items-center rounded-xl border border-border-default bg-bg-surface ${compact ? "gap-0.5 p-0.5" : "gap-1.5 p-1"}`}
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
            className={`rounded-lg px-1.5 sm:px-2 py-1 text-[9px] sm:text-[10px] font-bold uppercase tracking-wide sm:tracking-wider transition-all ${
              isActive
                ? "bg-accent-primary/20 text-accent-primary border border-accent-primary/40"
                : "border border-transparent text-text-muted hover:bg-bg-elevated hover:text-text-primary"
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
