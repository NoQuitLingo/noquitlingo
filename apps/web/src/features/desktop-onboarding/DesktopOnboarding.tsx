import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  FileUp,
  BookOpen,
  Library,
  AudioLines,
  Mic,
  Captions,
} from "lucide-react";
import type { AiConsentFeature } from "@noquitlingo/api";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { useI18n } from "@noquitlingo/i18n/react";
import PodcastChannelDiscovery from "../../components/podcast/PodcastChannelDiscovery";
import { Button } from "../../components/ui";
import {
  BackArrowIcon,
  ForwardArrowIcon,
} from "../../components/ui/DirectionalIcons";
import { useOptionalToast } from "../../components/ui/Toast";
import { useOptionalWebContentUploads } from "../content-upload/ContentUploadExperience";
import { WelcomeArtwork } from "./DesktopOnboardingArt";
import books from "./artwork/books.webp";
import dictionary from "./artwork/dictionary.webp";
import homeLookupMotion from "./artwork/home-pull-word-lookup.webp";
import listening from "./artwork/listening.webp";
import lookup from "./artwork/lookup.webp";
import podcastListen from "./artwork/podcast-listen.webp";
import podcastRanking from "./artwork/podcast-ranking.webp";
import podcasts from "./artwork/podcasts.webp";
import reader from "./artwork/reader.webp";
import safariLookupMotion from "./artwork/safari-share-lookup.webp";
import shareLookup from "./artwork/share-lookup.webp";
import stats from "./artwork/stats.webp";
import type { DesktopOnboardingStep } from "./useDesktopHomeOnboarding";

const tour = "navigation:dashboard.tour";

const welcomeSlides = [
  {
    titleKey: `${tour}.library`,
    shots: [
      [`${tour}.books`, books],
      [`${tour}.podcasts`, podcasts],
    ],
  },
  {
    titleKey: `${tour}.reading`,
    shots: [
      [`${tour}.reader`, reader],
      [`${tour}.lookup`, lookup],
    ],
  },
  {
    titleKey: `${tour}.listening`,
    shots: [
      [`${tour}.listen`, podcastListen],
      [`${tour}.intensive`, listening],
    ],
  },
  {
    titleKey: `${tour}.progress`,
    shots: [
      [`${tour}.studyTime`, stats],
      [`${tour}.ranking`, podcastRanking],
    ],
  },
  {
    titleKey: "navigation:tabs.dictionary",
    shots: [
      [`${tour}.dictionaryInApp`, dictionary, homeLookupMotion],
      [`${tour}.dictionaryInSafari`, shareLookup, safariLookupMotion],
    ],
  },
] as const;

function BookSetup({
  hasBook,
  onNext,
}: {
  hasBook: boolean;
  onNext: () => void;
}) {
  const { t } = useI18n();
  const formatsId = useId();
  const uploads = useOptionalWebContentUploads();
  const readingJobs =
    uploads?.snapshot.items.filter((item) => item.contentKind === "reading") ??
    [];
  const ready = readingJobs.some((item) => item.phase === "ready");
  const uploading = readingJobs.some((item) =>
    ["waiting", "uploading", "checking", "indexing"].includes(item.phase),
  );
  const needsAttention = readingJobs.some((item) =>
    ["paused", "reselect", "failed", "removed", "expired"].includes(item.phase),
  );

  useEffect(() => {
    if ((!hasBook && !ready) || uploading || needsAttention) return;
    const timer = window.setTimeout(onNext, ready ? 900 : 0);
    return () => window.clearTimeout(timer);
  }, [hasBook, ready, uploading, needsAttention, onNext]);

  return (
    <div className="space-y-4 rounded-2xl border border-border-subtle bg-surface-card p-4 sm:space-y-5 sm:px-6 sm:py-8">
      <p id={formatsId} className="text-sm leading-relaxed text-text-secondary">
        {t("sources:uploads.drop.supportedA11y")}
      </p>
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <Button
          type="button"
          size="lg"
          aria-describedby={formatsId}
          disabled={!uploads?.enabled || uploading}
          onClick={() => uploads?.openFilePicker("reading")}
        >
          <FileUp aria-hidden="true" className="h-4 w-4" />
          {t("navigation:dashboard.setup.chooseBookFile")}
        </Button>
        <Button type="button" size="lg" variant="ghost" onClick={onNext}>
          {t(
            hasBook
              ? "navigation:dashboard.setup.findPodcasts"
              : "navigation:dashboard.setup.skipBook",
          )}
          <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

const LearningExample = lazy(() => import("./LearningExample"));
const featureIcons = {
  phrase: BookOpen,
  library: Library,
  clip: AudioLines,
  dictation: Mic,
  live_cc: Captions,
};
const examples = Object.keys(featureIcons) as AiConsentFeature[];

export default function HomeOnboarding({
  step,
  hasBook,
  hasPodcast,
  onStep,
  onFinish,
}: {
  step: DesktopOnboardingStep;
  hasBook: boolean;
  hasPodcast: boolean;
  onStep: (step: DesktopOnboardingStep) => void;
  onFinish: () => void;
}) {
  const { t, formatter } = useI18n();
  const notice = useOptionalToast();
  const [slideIndex, setSlideIndex] = useState(0);
  const [subscribed, setSubscribed] = useState(false);
  const [example, setExample] = useState<AiConsentFeature | null>(null);
  const screenRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const goToPodcasts = useCallback(() => onStep("podcasts"), [onStep]);
  const slide = welcomeSlides[slideIndex];
  const lastSlide = slideIndex === welcomeSlides.length - 1;

  useEffect(() => {
    if (screenRef.current) screenRef.current.scrollTop = 0;
    headingRef.current?.focus({ preventScroll: true });
  }, [step, slideIndex, example]);

  const headingClass = "font-serif font-semibold tracking-tight outline-none";
  const welcome = step === "welcome";
  const canBack = step !== "book" && (step !== "podcasts" || !hasBook);
  const canFinishPodcasts = hasBook || hasPodcast || subscribed;
  const steps = [
    ["book", "navigation:dashboard.setup.addBook"],
    ["podcasts", "navigation:dashboard.setup.findPodcasts"],
    ["permissions", "settings:aiConsent.welcome"],
  ] as const;

  if (step === "permissions" && example)
    return (
      <Suspense fallback={<p role="status">{t("common:status.loading")}</p>}>
        <LearningExample feature={example} onBack={() => setExample(null)} />
      </Suspense>
    );

  return (
    <main
      ref={screenRef}
      className="h-safe-viewport overflow-y-auto overscroll-y-contain bg-surface-canvas text-text-primary"
      data-testid="desktop-onboarding"
      data-step={step}
    >
      {welcome ? (
        <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col justify-center gap-7 px-5 py-8 sm:gap-10 sm:px-10 sm:py-12">
          <div className="grid items-center gap-6 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:gap-12">
            <div className="space-y-4 sm:space-y-5">
              <p
                dir="ltr"
                className="w-fit font-mono text-sm tabular-nums text-text-secondary"
              >
                {formatter.formatNumber(slideIndex + 1)} /{" "}
                {formatter.formatNumber(welcomeSlides.length)}
              </p>
              <h1
                ref={headingRef}
                tabIndex={-1}
                className={`${headingClass} text-4xl sm:text-5xl`}
              >
                {t(slide.titleKey)}
              </h1>
            </div>
            <WelcomeArtwork shots={slide.shots} />
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-border-subtle pt-4 sm:gap-5">
            <div
              className="flex flex-wrap items-center gap-1"
              role="group"
              aria-label={t("navigation:dashboard.setup.show")}
            >
              {welcomeSlides.map(({ titleKey }, index) => (
                <button
                  key={titleKey}
                  type="button"
                  aria-label={t(titleKey)}
                  aria-current={index === slideIndex ? "step" : undefined}
                  onClick={() => setSlideIndex(index)}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-transparent hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  <span
                    className={`h-2 rounded-full ${index === slideIndex ? "w-5 bg-action-primary-bg" : "w-2 bg-border-strong"}`}
                  />
                </button>
              ))}
            </div>
            <div className="ms-auto flex flex-wrap items-center gap-2">
              {slideIndex > 0 && (
                <Button
                  variant="outline"
                  type="button"
                  size="lg"
                  onClick={() => setSlideIndex(slideIndex - 1)}
                >
                  <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
                  {t("common:actions.back")}
                </Button>
              )}
              <Button
                type="button"
                size="lg"
                onClick={() =>
                  lastSlide ? onStep("book") : setSlideIndex(slideIndex + 1)
                }
              >
                {t("common:actions.continue")}
                <ForwardArrowIcon aria-hidden="true" className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="mx-auto w-full max-w-6xl space-y-5 px-5 py-7 sm:space-y-8 sm:px-10 sm:pb-8 sm:pt-16">
          <header className="border-b border-border-subtle pb-4">
            <p className="font-semibold">
              {t("navigation:dashboard.setup.title")}
            </p>
          </header>
          <div className="grid min-w-0 gap-6 md:grid-cols-[minmax(10rem,13rem)_minmax(0,1fr)] md:gap-10">
            <ol
              className="flex flex-wrap gap-2 md:flex-col md:gap-3"
              aria-label={t("navigation:dashboard.setup.title")}
            >
              {steps.map(([id, label], index) => (
                <li
                  key={id}
                  aria-current={step === id ? "step" : undefined}
                  className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm ${step === id ? "bg-surface-raised font-semibold text-text-primary" : "text-text-secondary"}`}
                >
                  <span
                    aria-hidden="true"
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${step === id ? "border-action-primary-bg bg-action-primary-bg text-action-primary-fg" : "border-border-strong"}`}
                  >
                    {formatter.formatNumber(index + 1)}
                  </span>
                  {t(label)}
                </li>
              ))}
            </ol>
            <div className="min-w-0 space-y-5">
              <h1
                ref={headingRef}
                tabIndex={-1}
                className={`${headingClass} text-3xl sm:text-4xl`}
              >
                {t(
                  step === "permissions"
                    ? "settings:aiConsent.welcome"
                    : step === "book"
                      ? "navigation:dashboard.setup.addBook"
                      : "navigation:dashboard.setup.findPodcasts",
                )}
              </h1>
              {step === "book" ? (
                <BookSetup hasBook={hasBook} onNext={goToPodcasts} />
              ) : step === "podcasts" ? (
                <div
                  className="max-h-[min(48dvh,27rem)] overflow-y-auto overscroll-contain p-1"
                  data-testid="desktop-onboarding-discovery"
                >
                  <PodcastChannelDiscovery
                    compact
                    showSubscribeSuccessNotice={false}
                    onNotify={notice?.addToast}
                    onSubscribed={() => setSubscribed(true)}
                  />
                </div>
              ) : (
                <>
                  <p className="text-text-secondary">
                    {t("settings:aiConsent.intro")}
                  </p>
                  <ul className="divide-y divide-border-subtle rounded-2xl border border-border-subtle bg-surface-card">
                    {examples.map((feature) => {
                      const Icon = featureIcons[feature];
                      const title = t(`settings:aiConsent.${feature}.title`);
                      return (
                        <li key={feature}>
                          <button
                            type="button"
                            onClick={() => setExample(feature)}
                            aria-label={title}
                            className="flex w-full items-center gap-4 rounded-xl px-5 py-3.5 text-start text-text-primary hover:bg-surface-raised focus-visible:outline-action-primary-bg"
                          >
                            <Icon size={20} className="text-text-secondary" />
                            <span className="flex-1">
                              <span className="block font-semibold">
                                {title}
                              </span>
                              <span className="block text-sm leading-relaxed text-text-secondary">
                                {t(`settings:aiConsent.${feature}.summary`)}
                              </span>
                            </span>
                            <ForwardChevronIcon
                              size={18}
                              className="text-text-muted"
                            />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
              {step !== "book" && (
                <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
                  {canBack && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() =>
                        onStep(step === "permissions" ? "podcasts" : "book")
                      }
                    >
                      <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
                      {t("common:actions.back")}
                    </Button>
                  )}
                  <div className="ms-auto">
                    {step === "podcasts" ? (
                      <Button
                        type="button"
                        size="lg"
                        variant={canFinishPodcasts ? "primary" : "outline"}
                        onClick={() => onStep("permissions")}
                      >
                        {t(
                          canFinishPodcasts
                            ? "navigation:dashboard.setup.done"
                            : "common:actions.notNow",
                        )}
                        <ForwardArrowIcon
                          aria-hidden="true"
                          className="h-4 w-4"
                        />
                      </Button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={onFinish}
                        >
                          {t("settings:aiConsent.skip")}
                        </Button>
                        <Button type="button" size="lg" onClick={onFinish}>
                          {t("settings:aiConsent.finish")}
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
