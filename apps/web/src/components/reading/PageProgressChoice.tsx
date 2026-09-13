import { useRef, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";

export function PageProgressChoice({
  conflict,
  onChoose,
}: {
  conflict: { localPage: number; remotePage: number } | null;
  onChoose(choice: "local" | "remote"): Promise<unknown>;
}) {
  const { t, formatter } = useI18n();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!conflict) return null;
  const choose = async (choice: "local" | "remote") => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFailed(false);
    try {
      await onChoose(choice);
    } catch {
      setFailed(true);
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return (
    <section
      aria-label={t("content:pageProgress.chooseTitle")}
      className="fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+6rem)] z-50 mx-auto max-w-lg rounded-xl border border-border-default bg-surface-card p-4 text-text-primary shadow-lg"
    >
      <p className="mb-3 text-sm font-semibold">
        {t("content:pageProgress.chooseTitle")}
      </p>
      <div className="flex flex-wrap gap-2">
        {(["local", "remote"] as const).map((choice) => (
          <button
            key={choice}
            type="button"
            disabled={pending}
            onClick={() => void choose(choice)}
            className="rounded-lg border border-border-default px-3 py-2 text-sm hover:bg-surface-canvas disabled:opacity-50"
          >
            {t(
              choice === "local"
                ? "content:pageProgress.localChoice"
                : "content:pageProgress.remoteChoice",
              {
                page: formatter.formatNumber(
                  (choice === "local"
                    ? conflict.localPage
                    : conflict.remotePage) + 1,
                ),
              },
            )}
          </button>
        ))}
      </div>
      {failed ? (
        <p role="alert" className="mt-2 text-sm text-status-error-fg">
          {t("content:pageProgress.choiceFailed")}
        </p>
      ) : null}
    </section>
  );
}
