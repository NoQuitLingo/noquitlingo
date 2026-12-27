import { useI18n } from "@noquitlingo/i18n/react";

export function ReleaseHighlights({
  version,
  highlights,
}: {
  version: string;
  highlights: readonly string[];
}) {
  const { t } = useI18n();
  return (
    <article className="space-y-3">
      <h2 className="text-lg font-semibold text-text-primary">
        {t("settings:screen.version", { version })}
      </h2>
      <ul className="list-disc space-y-2 ps-5 leading-relaxed text-text-secondary [overflow-wrap:anywhere]">
        {highlights.map((highlight, index) => (
          <li key={index} dir="auto">
            {highlight}
          </li>
        ))}
      </ul>
    </article>
  );
}
