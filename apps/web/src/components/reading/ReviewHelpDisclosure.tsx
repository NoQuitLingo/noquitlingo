import type { ReactNode } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useHelpDisclosure } from "@lumoralingo/shared";

export function ReviewHelpDisclosure({
  identity,
  available = true,
  onExpose,
  children,
}: {
  identity: string | null;
  available?: boolean;
  onExpose?: (eventId: string) => Promise<boolean>;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const disclosure = useHelpDisclosure({ identity, available, onExpose });
  if (disclosure.allowed) return <>{children}</>;
  return (
    <div role="status" className="space-y-2 p-4 text-sm text-text-secondary">
      <p>
        {t(
          disclosure.failed
            ? "dictionary:cache.readFailed"
            : "common:status.loading",
        )}
      </p>
      {disclosure.failed ? (
        <button
          type="button"
          className="text-action-primary-bg"
          onClick={() => void disclosure.admit()}
        >
          {t("common:actions.retry")}
        </button>
      ) : null}
    </div>
  );
}
