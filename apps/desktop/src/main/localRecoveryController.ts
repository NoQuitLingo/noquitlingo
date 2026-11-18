import type { MessageKey, MessageValues } from "@lumoralingo/i18n";
import type {
  OpenDialogOptions,
  SaveDialogOptions,
  MessageBoxOptions,
} from "electron";
import type { DesktopLocalRecoveryResult } from "../shared/ipc";
import type { RecoveryCommandResult } from "./localRecoveryCommand";

export type LocalRecoveryContext = {
  profileId: string | null;
  profileName: string;
  backendBaseUrl: string;
  contentRoot?: string;
  dictionaryRoot?: string;
};

export function createLocalRecoveryController(options: {
  isAllowed(): boolean;
  freezeSettings(): Promise<() => void>;
  getContext(purpose: "backup" | "restore"): Promise<LocalRecoveryContext>;
  run(request: Record<string, unknown>): Promise<RecoveryCommandResult>;
  install(
    stageId: string,
    context: LocalRecoveryContext,
    restoredProfileId: string,
  ): Promise<void>;
  translate(key: MessageKey, values?: MessageValues): string;
  dialogs: {
    save(
      options: SaveDialogOptions,
    ): Promise<{ canceled: boolean; filePath?: string }>;
    open(
      options: OpenDialogOptions,
    ): Promise<{ canceled: boolean; filePaths: string[] }>;
    confirm(options: MessageBoxOptions): Promise<{ response: number }>;
  };
}) {
  let busy = false;
  let idle = Promise.resolve();
  const t = options.translate;

  const perform = async (
    purpose: "backup" | "restore",
  ): Promise<DesktopLocalRecoveryResult> => {
    if (busy) return { status: "failed", reason: "busy" };
    if (!options.isAllowed())
      return { status: "failed", reason: "unavailable" };
    busy = true;
    let markIdle!: () => void;
    idle = new Promise<void>((resolve) => {
      markIdle = resolve;
    });
    let release: (() => void) | undefined;
    let stageId: string | undefined;
    let transferred = false;
    let workerUnsafe = false;
    const run = async (request: Record<string, unknown>) => {
      const response = await options.run(request);
      if (!response.ok) {
        workerUnsafe ||= response.code === "recovery.owner_stop_failed";
        throw new Error(response.code);
      }
      return response.result;
    };
    try {
      const selected =
        purpose === "backup"
          ? await options.dialogs.save({
              title: t("desktop:localRecovery.create"),
              defaultPath: `lumoralingo-${new Date().toISOString().replace(/[:.]/g, "-")}.lumora-recovery`,
              filters: [
                {
                  name: t("desktop:localRecovery.archive"),
                  extensions: ["lumora-recovery"],
                },
              ],
            })
          : await options.dialogs.open({
              title: t("desktop:localRecovery.restore"),
              properties: ["openFile"],
              filters: [
                {
                  name: t("desktop:localRecovery.archive"),
                  extensions: ["lumora-recovery"],
                },
              ],
            });
      const path =
        "filePaths" in selected ? selected.filePaths[0] : selected.filePath;
      if (selected.canceled || !path) return { status: "cancelled" };
      release = await options.freezeSettings();
      if (!options.isAllowed())
        return { status: "failed", reason: "unavailable" };
      const context = await options.getContext(purpose);
      if (purpose === "backup") {
        if (!context.profileId || !context.contentRoot)
          return { status: "failed", reason: "unavailable" };
        await run({
          operation: "backup",
          destination: path,
          profile_id: context.profileId,
          content_root: context.contentRoot,
          dictionary_root: context.dictionaryRoot,
        });
        return { status: "completed" };
      }
      const staged = await run({ operation: "stage", archive: path });
      if (
        typeof staged.stage_id !== "string" ||
        !/^local-recovery-stage-[a-z0-9_]{8,32}$/.test(staged.stage_id)
      )
        throw new Error("recovery.invalid_response");
      stageId = staged.stage_id;
      const profile = staged.profile as Record<string, unknown> | undefined;
      if (
        !profile ||
        typeof profile.local_profile_id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(profile.local_profile_id) ||
        typeof profile.display_name !== "string" ||
        profile.display_name.length > 128
      )
        throw new Error("recovery.invalid_response");
      const confirmation = await options.dialogs.confirm({
        type: "warning",
        title: t("desktop:localRecovery.confirmTitle"),
        message: t("desktop:localRecovery.confirm", {
          current:
            context.profileName || t("desktop:localRecovery.currentData"),
          incoming: profile.display_name,
        }),
        buttons: [
          t("desktop:localRecovery.cancel"),
          t("desktop:localRecovery.restore"),
        ],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (confirmation.response !== 1) return { status: "cancelled" };
      if (!options.isAllowed())
        return { status: "failed", reason: "unavailable" };
      // Owner handles all failures after this point, with windows closed before
      // stopping processes. It must restart or remain safely closed.
      transferred = true;
      await options.install(stageId, context, profile.local_profile_id);
      return { status: "completed" };
    } catch {
      return { status: "failed", reason: "failed" };
    } finally {
      if (stageId && !transferred && !workerUnsafe) {
        await options
          .run({ operation: "discard", stage_id: stageId })
          .catch(() => undefined);
      }
      try {
        release?.();
      } finally {
        busy = false;
        markIdle();
      }
    }
  };

  return {
    backup: () => perform("backup"),
    restore: () => perform("restore"),
    isBusy: () => busy,
    async waitForIdle(timeoutMs = 15_000): Promise<void> {
      if (!busy) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          idle,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("recovery.owner_stop_failed")),
              timeoutMs,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
