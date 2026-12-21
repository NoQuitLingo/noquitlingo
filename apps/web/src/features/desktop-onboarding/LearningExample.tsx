import { useEffect, useRef } from "react";
import type { AiConsentFeature } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { BackArrowIcon } from "../../components/ui/DirectionalIcons";
import { Button } from "../../components/ui";
import { ReadingExample } from "./ReadingExample";
import { LibraryExample } from "./LibraryExample";
import { PodcastExample } from "./PodcastExample";

export default function LearningExample({
  feature,
  onBack,
}: {
  feature: AiConsentFeature;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <main className="h-safe-viewport overflow-y-auto bg-surface-canvas text-text-primary">
      <div className="mx-auto max-w-6xl px-6 pb-36 pt-6 lg:px-12">
        <header className="mb-12 flex flex-wrap items-center justify-between gap-4">
          <Button type="button" variant="ghost" onClick={onBack}>
            <BackArrowIcon size={18} />
            {t("settings:aiConsent.backToFeatures")}
          </Button>
          <h1
            tabIndex={-1}
            ref={heading}
            className="font-semibold text-text-secondary outline-none"
          >
            {t(`settings:aiConsent.${feature}.title`)}
          </h1>
        </header>
        {feature === "library" ? (
          <LibraryExample />
        ) : feature === "phrase" || feature === "dictation" ? (
          <ReadingExample dictation={feature === "dictation"} />
        ) : (
          <PodcastExample subtitles={feature === "live_cc"} />
        )}
      </div>
    </main>
  );
}
