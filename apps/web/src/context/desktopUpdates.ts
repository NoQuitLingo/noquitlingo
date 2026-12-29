import { createContext, useContext, useLayoutEffect } from "react";
import type { Dispatch, SetStateAction } from "react";
import { message } from "@noquitlingo/i18n";
import type { UpdateCommand, UpdateState } from "@noquitlingo/shared/updates";

export const updateProgressLabels = {
  downloading: "settings:updates.downloading",
  verifying: "desktop:updater.verifying",
  installing: "settings:updates.installing",
  restarting: "desktop:updater.restarting",
} as const;

export function isUpdating(
  phase: UpdateState["phase"],
): phase is keyof typeof updateProgressLabels {
  return phase in updateProgressLabels;
}

export function serverRequirement(state: UpdateState) {
  const { latestVersion: release, latestMinimumServerVersion: minimum } = state;
  return release && minimum && release !== state.version
    ? message("settings:about.releaseRequiresServer", { release, minimum })
    : message("settings:updates.serverTooOld");
}

export type UserUpdateCommand = Exclude<
  UpdateCommand,
  { type: "startup" | "context" }
>;

export const DesktopUpdates = createContext<{
  state: UpdateState;
  notice: HTMLElement | null;
  run(command: UserUpdateCommand): void;
  review(version: string): void;
} | null>(null);

export const UpdateBlockers = createContext<Dispatch<
  SetStateAction<number>
> | null>(null);

// A call can stay active across routes. Report only a local busy flag, never
// the activity, account or recording to the updater.
export function useDeferDesktopUpdate(busy: boolean) {
  const change = useContext(UpdateBlockers);
  useLayoutEffect(() => {
    if (!change || !busy) return;
    change((count) => count + 1);
    return () => change((count) => count - 1);
  }, [busy, change]);
}
