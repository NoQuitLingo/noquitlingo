import { useContext, type MouseEventHandler } from "react";
import { NotebookText, ScrollText, Tag } from "lucide-react";
import { Link } from "react-router-dom";
import { useI18n } from "@noquitlingo/i18n/react";
import { LegalDocumentLink } from "../auth/SignupLegalNotice";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { useOptionalToast } from "../../components/ui/Toast";
import { version as webVersion } from "../../../package.json";
import { DesktopUpdates } from "../../context/desktopUpdates";
import { writeDesktopClipboardText } from "../../utils/desktopBridge";
import { DesktopUpdateSettings } from "./DesktopUpdateSettings";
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
  const toast = useOptionalToast();
  const updates = useContext(DesktopUpdates);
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
      toast?.addToast(t("settings:about.copied"), "success");
    } catch {
      toast?.addToast(t("settings:about.copyFailed"), "error");
    }
  };

  return (
    <div className="flex flex-1 flex-col">
      {desktop && updates ? (
        <DesktopUpdateSettings
          updates={updates}
          installedVersion={versionText}
          onCopyVersion={copyVersion}
        />
      ) : versionText ? (
        <div className={`${rowClassName} pb-4 md:py-2`}>
          <Tag aria-hidden="true" className={rowIconClassName} />
          <p className="min-w-0 flex-1 break-words text-text-primary">
            {versionText}
          </p>
          <button
            type="button"
            className="min-h-12 max-w-[50%] rounded-lg px-3 font-sans text-sm font-medium tracking-normal text-text-primary hover:bg-action-ghost-bgHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring md:min-h-10"
            onClick={() => void copyVersion()}
          >
            {t("settings:about.copyVersion")}
          </button>
        </div>
      ) : null}
      <section aria-label={t("settings:about.updatesAndSupport")}>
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
        {loadFeedback ? <FeedbackPanel /> : null}
      </section>
      <section aria-label={t("settings:about.legalAndCredits")}>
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
