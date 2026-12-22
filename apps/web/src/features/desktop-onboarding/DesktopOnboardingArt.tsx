import type { MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { ForwardArrowIcon } from "../../components/ui/DirectionalIcons";
import books from "./artwork/books.webp";
import listening from "./artwork/listening.webp";
import podcastListen from "./artwork/podcast-listen.webp";
import stats from "./artwork/stats.webp";
import "./desktopOnboarding.css";

function OrbitLines() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 600 380"
      className="pointer-events-none absolute inset-0 h-full w-full text-border-strong"
    >
      <g transform="rotate(-16 300 190)">
        <g fill="none" stroke="currentColor">
          <ellipse cx="300" cy="190" rx="245" ry="125" opacity=".6" />
          <ellipse cx="300" cy="190" rx="219" ry="103" />
          <ellipse cx="300" cy="190" rx="192" ry="81" opacity=".65" />
        </g>
        <circle className="desktop-orbit-dot" r="4" fill="currentColor" />
        <circle
          className="desktop-orbit-dot desktop-orbit-dot-inner"
          r="3"
          fill="currentColor"
        />
      </g>
      <path d="M78 112l2 7 7 2-7 2-2 7-2-7-7-2 7-2z" fill="currentColor" />
    </svg>
  );
}

export function WelcomeArtwork({
  shots,
}: {
  shots: readonly (readonly [
    label: MessageKey,
    src: string,
    motionSrc?: string,
  ])[];
}) {
  const { t } = useI18n();
  return (
    <div className="desktop-welcome-art relative isolate flex items-center justify-center overflow-hidden rounded-3xl border border-border-subtle bg-surface-raised px-6 py-8 sm:px-10 sm:py-12">
      <OrbitLines />
      <div
        className="relative flex w-full max-w-sm items-center justify-center gap-4 sm:gap-7"
        dir="ltr"
      >
        {shots.map(([label, src, motionSrc]) => (
          <figure
            key={label}
            className="desktop-welcome-shot min-w-0 max-w-44 flex-1"
          >
            <picture className="block">
              {motionSrc && (
                <source
                  media="(prefers-reduced-motion: no-preference)"
                  srcSet={motionSrc}
                />
              )}
              <img
                alt=""
                src={src}
                draggable={false}
                width={880}
                height={1912}
                // Narrow full-frame demos to keep the usual card height without
                // cropping actions near the bottom of the phone.
                className={`rounded-2xl border border-border-subtle bg-surface-card shadow-float ${
                  motionSrc
                    ? "mx-auto h-auto w-[84%]"
                    : "aspect-[11/20] w-full object-cover object-top"
                }`}
              />
            </picture>
            <figcaption
              dir="auto"
              className="mt-2 text-center text-xs font-medium text-text-secondary"
            >
              {t(label)}
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}

const showcaseImages = [podcastListen, books, listening, stats];

export function DesktopEmptyHome({ onOpenGuide }: { onOpenGuide: () => void }) {
  const { t } = useI18n();
  return (
    <section
      className="desktop-empty-home mx-auto grid w-full max-w-6xl items-center gap-10 md:gap-0"
      data-testid="desktop-empty-home"
    >
      <h1 className="min-w-0 px-3 text-center font-serif text-4xl font-semibold tracking-tight sm:px-6 lg:text-5xl">
        <button
          type="button"
          onClick={onOpenGuide}
          className="group inline-flex max-w-full cursor-pointer items-center gap-4 rounded-xl text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <span className="min-w-0 break-words underline-offset-8 group-hover:underline">
            {t("navigation:dashboard.setup.title")}
          </span>
          <ForwardArrowIcon
            aria-hidden="true"
            className="h-5 w-5 shrink-0 lg:h-6 lg:w-6"
          />
        </button>
      </h1>
      <div
        aria-hidden="true"
        className="desktop-home-showcase relative isolate mx-auto w-full"
        dir="ltr"
      >
        <OrbitLines />
        {showcaseImages.map((src) => (
          <img
            key={src}
            alt=""
            src={src}
            draggable={false}
            width={880}
            height={1912}
            className="desktop-home-showcase-shot absolute rounded-xl border border-border-subtle bg-surface-card shadow-float"
          />
        ))}
      </div>
    </section>
  );
}
