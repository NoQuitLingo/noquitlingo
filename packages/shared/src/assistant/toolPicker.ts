import { useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import type { AssistantController, View } from "./controller";
import { allTools, clientTools, serverTools, type Name } from "./domain";

const normalize = (text: string) =>
  text.toLowerCase().replace(/[_-]/g, " ").trim();

export type LabToolPickerProps = Pick<
  View,
  "state" | "actions" | "selected"
> & {
  controller: Pick<AssistantController, "setSelection">;
};

export function useLabToolPicker({
  state,
  actions,
  selected,
  controller,
}: LabToolPickerProps) {
  const { t, formatter } = useI18n();
  const owners = [
    { label: t("settings:liveAssistant.appTools"), names: clientTools },
    { label: t("settings:liveAssistant.studyTools"), names: serverTools },
  ];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const editable = state === "idle";
  const count = editable
    ? selected.length
    : actions.filter((name) => selected.includes(name)).length;
  const filtering = Boolean(query.trim());
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const groups = open
    ? owners
        .map(({ label, names }) => {
          const tools = names.flatMap((name) => {
            const checked = selected.includes(name);
            const available = actions.includes(name);
            if (!editable && !(checked && available)) return [];
            const title =
              name === "recorded_study_time"
                ? t("settings:liveAssistant.lab.studyTime")
                : t(`settings:liveAssistant.tools.${name}`);
            const description = t(
              `settings:liveAssistant.lab.descriptions.${name}`,
            );
            const searchText = normalize(
              `${label} ${label.replace("-", "")} ${name} ${title} ${description}`,
            );
            if (!terms.every((term) => searchText.includes(term))) return [];
            const hint = available
              ? description
              : t("settings:liveAssistant.lab.unavailable", { description });
            return [{ name, title, hint, checked }];
          });
          return { label, tools };
        })
        .filter((group) => group.tools.length > 0)
    : [];

  const total = formatter.formatNumber(allTools.length);
  return {
    open,
    searchLabel: t("settings:liveAssistant.lab.searchTools"),
    clearLabel: t("sources:library.actions.clearSearchTitle"),
    editable,
    filtering,
    query,
    setQuery,
    groups,
    summary: t("settings:liveAssistant.lab.selected", {
      count,
      formattedCount: formatter.formatNumber(count),
    }),
    allSelected: count === allTools.length,
    noneSelected: count === 0,
    selectAllLabel: filtering
      ? t("settings:liveAssistant.lab.selectAllCount", { total })
      : t("settings:liveAssistant.selectAllTools"),
    selectNoneLabel: filtering
      ? t("settings:liveAssistant.lab.selectNoneCount", { total })
      : t("settings:liveAssistant.selectNoTools"),
    footer: editable
      ? t("settings:liveAssistant.toolsHint")
      : t("settings:liveAssistant.lab.disconnectToEdit"),
    emptyText: filtering
      ? t("settings:liveAssistant.lab.noMatch")
      : t("settings:liveAssistant.lab.noTools"),
    toggleOpen() {
      setOpen(!open);
      if (open) setQuery("");
    },
    toggle(name: Name) {
      if (!editable) return;
      controller.setSelection(
        selected.includes(name)
          ? selected.filter((n) => n !== name)
          : [...selected, name],
      );
    },
    selectAll() {
      controller.setSelection(allTools);
    },
    selectNone() {
      controller.setSelection([]);
    },
  };
}
