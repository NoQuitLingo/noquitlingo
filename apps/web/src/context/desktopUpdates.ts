import { createContext, useContext, useLayoutEffect } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { UpdateCommand, UpdateState } from "@noquitlingo/shared/updates";

export function isUpdating(phase: UpdateState["phase"]) {
  return (
    phase === "downloading" ||
    phase === "verifying" ||
    phase === "installing" ||
    phase === "restarting"
  );
}

export type UserUpdateCommand = Exclude<
  UpdateCommand,
  { type: "startup" | "context" }
>;

export const DesktopUpdates = createContext<{
  state: UpdateState;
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
