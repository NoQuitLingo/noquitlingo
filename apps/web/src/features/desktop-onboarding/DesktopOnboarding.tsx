import { useCallback, useEffect, useId, useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { ApiError, type AiConsentChoice } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { formatAiConsentDisclosure } from "@lumoralingo/shared";
import PodcastChannelDiscovery from "../../components/podcast/PodcastChannelDiscovery";
import { Button } from "../../components/ui";
import {
  BackArrowIcon,
  ForwardArrowIcon,
} from "../../components/ui/DirectionalIcons";
import { useOptionalToast } from "../../components/ui/Toast";
import { useAiPermissionEditor } from "../../hooks/useAiPermissionEditor";
import { Toggle } from "../../views/settings/SettingsControls";
import { useWebContentUploads } from "../content-upload/ContentUploadExperience";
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
  const { openFilePicker, snapshot } = useWebContentUploads();
  const readingJobs = snapshot.items.filter(
    (item) => item.contentKind === "reading",
  );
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
          disabled={uploading}
          onClick={() => openFilePicker("reading")}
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

function PermissionOption({
  choice,
  pending,
  saving,
  onChange,
}: {
  choice: AiConsentChoice;
  pending: boolean;
  saving: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const disclosureId = useId();
  const title = t(`settings:aiConsent.${choice.feature}.title`);
  return (
    <li className="flex items-start justify-between gap-4 p-4 sm:gap-6 sm:p-5">
      <div className="min-w-0 space-y-1.5">
        <h2 className="text-base font-semibold">{title}</h2>
        <p
          id={disclosureId}
          className="break-words text-sm leading-relaxed text-text-secondary"
        >
          {t("settings:aiConsent.sharing")}{" "}
          {formatAiConsentDisclosure(choice, i18n)}
        </p>
      </div>
      <div className="shrink-0 pt-0.5">
        <Toggle
          ariaLabel={title}
          ariaDescribedBy={disclosureId}
          value={choice.enabled}
          disabled={pending}
          dimWhenDisabled={saving}
          onChange={onChange}
        />
      </div>
    </li>
  );
}

export default function DesktopOnboarding({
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
  const [madeChoice, setMadeChoice] = useState(false);
  const screenRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { query, pending, pendingFeature, save } = useAiPermissionEditor(
    step !== "welcome",
  );
  const choices = query.isSuccess ? query.data.choices : undefined;
  const permissionsUnavailable =
    choices?.length === 0 ||
    (query.error instanceof ApiError && query.error.status === 404);
  const goToPodcasts = useCallback(() => onStep("podcasts"), [onStep]);
  const slide = welcomeSlides[slideIndex];
  const lastSlide = slideIndex === welcomeSlides.length - 1;

  useEffect(() => {
    if (screenRef.current) screenRef.current.scrollTop = 0;
    headingRef.current?.focus({ preventScroll: true });
  }, [step, slideIndex]);

  const headingClass = "font-serif font-semibold tracking-tight outline-none";
  const welcome = step === "welcome";
  const canBack = step !== "book" && (step !== "podcasts" || !hasBook);
  const canFinishPodcasts = hasBook || hasPodcast || subscribed;
  const steps = [
    ["book", "navigation:dashboard.setup.addBook"],
    ["podcasts", "navigation:dashboard.setup.findPodcasts"],
    ["permissions", "settings:aiConsent.title"],
  ] as const;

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
              {steps
                .filter(
                  ([id]) =>
                    id !== "permissions" ||
                    choices?.length ||
                    step === "permissions",
                )
                .map(([id, label], index) => (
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
                  {query.isError ? (
                    <div className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">
                      <p>{t("settings:aiConsent.loadFailed")}</p>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void query.refetch()}
                      >
                        {t("common:actions.retry")}
                      </Button>
                    </div>
                  ) : choices === undefined ? (
                    <p role="status" className="text-sm text-text-secondary">
                      {t("common:status.loading")}
                    </p>
                  ) : choices.length === 0 ? (
                    <p className="text-sm text-text-secondary">
                      {t("settings:aiConsent.unavailable")}
                    </p>
                  ) : (
                    <ul className="max-h-[min(47dvh,26rem)] divide-y divide-border-subtle overflow-y-auto overscroll-contain rounded-2xl border border-border-subtle bg-surface-card">
                      {choices.map((choice) => (
                        <PermissionOption
                          key={choice.feature}
                          choice={choice}
                          pending={pending}
                          saving={pendingFeature === choice.feature}
                          onChange={(enabled) => {
                            void save(choice, enabled).then((saved) => {
                              if (saved) setMadeChoice(true);
                            });
                          }}
                        />
                      ))}
                    </ul>
                  )}
                  {choices?.length ? (
                    <p className="text-sm text-text-secondary">
                      {t("settings:aiConsent.footer")}
                    </p>
                  ) : null}
                </>
              )}
              {step !== "book" && (
                <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
                  {canBack && (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={pending}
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
                        onClick={() =>
                          permissionsUnavailable
                            ? onFinish()
                            : onStep("permissions")
                        }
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
                      <Button
                        type="button"
                        size="lg"
                        disabled={pending}
                        onClick={onFinish}
                      >
                        {t(
                          madeChoice ||
                            choices?.some((choice) => choice.enabled) ||
                            permissionsUnavailable
                            ? "common:actions.continue"
                            : "settings:aiConsent.skip",
                        )}
                        <ForwardArrowIcon
                          aria-hidden="true"
                          className="h-4 w-4"
                        />
                      </Button>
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
