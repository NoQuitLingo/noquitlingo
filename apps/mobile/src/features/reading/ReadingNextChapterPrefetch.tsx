import { useEffect, useState } from "react";
import { authFetch } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useClientReadQuery } from "@lumoralingo/shared";
import { readingCoreResource } from "@lumoralingo/shared/client-cache";
import { getMobileClientCache } from "../../lib/mobileClientCache";

/** One adjacent content-only read after the visible reader settles. Reusing the
 * entry Query gives the next route an immediate snapshot while the shared cache
 * owns persistence, coalescing, age and account/revision invalidation. No reader,
 * progress controller, learning state or asset downloads are started here. */
export function ReadingNextChapterPrefetch({
  sourceId,
  active,
}: {
  sourceId: string;
  active: boolean;
}) {
  const { locale } = useI18n();
  const [readySourceId, setReadySourceId] = useState<string | null>(null);
  useEffect(() => {
    setReadySourceId(null);
    if (!active) return;
    const timer = setTimeout(() => setReadySourceId(sourceId), 750);
    return () => clearTimeout(timer);
  }, [active, sourceId]);

  useClientReadQuery({
    cache: getMobileClientCache(),
    resource: readingCoreResource(authFetch, {
      sourceId,
      locale,
      includeSentences: false,
    }),
    queryKey: ["reading-core"],
    enabled: active && readySourceId === sourceId,
  });
  return null;
}
