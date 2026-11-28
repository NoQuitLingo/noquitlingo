import { useState, type MouseEventHandler } from "react";
import { CircleHelp, NotebookText, ScrollText, Tag } from "lucide-react";
import { Link } from "react-router-dom";
import { useI18n } from "@lumoralingo/i18n/react";
import { LegalDocumentLink } from "../auth/SignupLegalNotice";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { version as webVersion } from "../../../package.json";
import { writeDesktopClipboardText } from "../../utils/desktopBridge";
import { FeedbackPanel } from "./FeedbackPanel";

const rowClassName =
  "flex min-h-14 w-full items-center gap-3 py-3 text-base font-medium md:min-h-12 md:font-serif md:tracking-wide";
const linkClassName = `${rowClassName} text-text-primary hover:bg-action-ghost-bgHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring`;
const rowIconClassName = "h-5 w-5 shrink-0 text-text-muted md:hidden";

export function AboutSettingsContent({
  desktop,
  desktopVersion,
  loadFeedback = true,
  onOpenDetail,
}: {
  desktop: boolean;
  desktopVersion?: string;
  loadFeedback?: boolean;
  onOpenDetail?: MouseEventHandler<HTMLAnchorElement>;
}) {
  const { t } = useI18n();
  const [copyStatus, setCopyStatus] = useState<
    "copyVersion" | "copied" | "copyFailed"
  >("copyVersion");
  const version = desktop ? desktopVersion : webVersion;
  const versionText = version
    ? t("settings:screen.version", { version })
    : null;

  const copyVersion = async () => {
    if (!versionText) return;
    const platform = desktop ? "Desktop" : "Web";
    const text = `${t("common:appName")} (${platform})\n${versionText}`;
    try {
      if (!(desktop && (await writeDesktopClipboardText(text)))) {
        await navigator.clipboard.writeText(text);
      }
      setCopyStatus("copied");
    } catch {
      setCopyStatus("copyFailed");
    }
  };

  return (
    <div className="flex flex-1 flex-col">
      {versionText ? (
        <div className={`${rowClassName} pb-4 md:py-2`}>
          <Tag aria-hidden="true" className={rowIconClassName} />
          <p className="min-w-0 flex-1 break-words text-text-primary">
            {versionText}
          </p>
          <button
            type="button"
            aria-label={t("settings:about.copyVersion")}
            className="min-h-12 max-w-[50%] rounded-lg px-3 font-sans text-sm font-medium tracking-normal text-text-primary hover:bg-action-ghost-bgHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring md:min-h-10"
            onClick={() => void copyVersion()}
          >
            <span aria-live="polite">{t(`settings:about.${copyStatus}`)}</span>
          </button>
        </div>
      ) : null}
      <section
        className="border-t border-border-subtle pt-4 md:border-0 md:pt-0"
        aria-label={t("settings:about.updatesAndSupport")}
      >
        <h2 className="mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted md:hidden">
          {t("settings:about.updatesAndSupport")}
        </h2>
        <Link
          to="/settings/whats-new"
          onClick={onOpenDetail}
          className={linkClassName}
        >
          <NotebookText aria-hidden="true" className={rowIconClassName} />
          <span className="min-w-0 flex-1">{t("settings:about.whatsNew")}</span>
          <ForwardChevronIcon
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-text-muted"
          />
        </Link>
        <div className={rowClassName}>
          <CircleHelp aria-hidden="true" className={rowIconClassName} />
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-text-secondary">
              {t("settings:about.helpCenter")}
            </span>
            <span className="font-sans text-xs font-normal tracking-normal text-text-muted md:text-sm">
              {t("settings:about.comingSoon")}
            </span>
          </div>
        </div>
        {loadFeedback ? <FeedbackPanel /> : null}
      </section>
      <section
        className="mt-4 border-t border-border-subtle pt-4 md:mt-0 md:border-0 md:pt-0"
        aria-label={t("settings:about.legalAndCredits")}
      >
        <h2 className="mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted md:hidden">
          {t("settings:about.legalAndCredits")}
        </h2>
        <Link
          to="/settings/open-source-licenses"
          onClick={onOpenDetail}
          className={linkClassName}
        >
          <ScrollText aria-hidden="true" className={rowIconClassName} />
          <span className="min-w-0 flex-1">
            {t("settings:about.openSourceLicenses")}
          </span>
          <ForwardChevronIcon
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-text-muted"
          />
        </Link>
      </section>
    </div>
  );
}

export function AboutLegalFooter({ className = "" }: { className?: string }) {
  return (
    <footer
      className={`flex flex-wrap items-baseline justify-center gap-x-2 text-center text-sm text-text-muted ${className}`}
    >
      <LegalDocumentLink document="terms" />
      <span aria-hidden="true">·</span>
      <LegalDocumentLink document="privacy" />
    </footer>
  );
}
