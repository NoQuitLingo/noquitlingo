import { useEffect, useState } from "react";
import { CircleHelp, Copy, Newspaper, Scale } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { useI18n } from "@lumoralingo/i18n/react";
import AppTopNav from "../../components/layout/AppTopNav";
import { BackIconButton } from "../../components/ui/BackIconButton";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { version as webVersion } from "../../../package.json";
import {
  getDesktopRuntimeInfo,
  isDesktopRuntime,
  writeDesktopClipboardText,
} from "../../utils/desktopBridge";
import { navigateBackOr } from "../../utils/navigation";
import { FeedbackPanel } from "./FeedbackPanel";

const plannedEntries = [
  { labelKey: "settings:about.helpCenter", icon: CircleHelp },
  { labelKey: "settings:about.legal", icon: Scale },
] as const;

export default function AboutSettingsPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const desktop = isDesktopRuntime();
  const [desktopVersion, setDesktopVersion] = useState<string>();
  const [copyStatus, setCopyStatus] = useState<
    "copyVersion" | "copied" | "copyFailed"
  >("copyVersion");
  const version = desktop ? desktopVersion : webVersion;
  const versionText = version
    ? t("settings:screen.version", { version })
    : null;

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void getDesktopRuntimeInfo()
      .then((info) => {
        if (active) setDesktopVersion(info?.appVersion);
      })
      .catch(() => {
        // Desktop metadata is optional and must not block About.
      });
    return () => {
      active = false;
    };
  }, [desktop]);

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
    <div className="flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary lg:bg-surface-desktopCanvas">
      <AppTopNav activeTab="settings" />
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
        <div className="mx-auto max-w-2xl px-6 pt-6 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:p-12">
          <div className="mb-8 flex items-center gap-3">
            <BackIconButton
              label={t("settings:screen.backToSettings")}
              onClick={() => navigateBackOr(navigate, "/settings")}
            />
            <h1 className="min-w-0 font-serif text-3xl font-bold">
              {t("settings:screen.categories.about")}
            </h1>
          </div>
          <div className="mb-5 flex items-center gap-4">
            <img
              src="/lumoralingo-icon-bubble.svg"
              alt=""
              width={48}
              height={48}
              className="shrink-0"
            />
            <div className="min-w-0 space-y-1">
              <p className="text-lg font-semibold">{t("common:appName")}</p>
              {versionText ? (
                <div className="flex flex-wrap items-center gap-x-3">
                  <p className="text-sm text-text-secondary">{versionText}</p>
                  <button
                    type="button"
                    aria-label={t("settings:about.copyVersion")}
                    className="inline-flex min-h-12 max-w-full items-center gap-2 rounded-lg px-2 text-start text-sm font-medium text-text-primary hover:bg-action-ghost-bgHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    onClick={() => void copyVersion()}
                  >
                    <Copy aria-hidden="true" className="h-4 w-4 shrink-0" />
                    <span aria-live="polite">
                      {t(`settings:about.${copyStatus}`)}
                    </span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
          <section
            className="border-t border-border-subtle pt-4"
            aria-labelledby="about-updates-and-support"
          >
            <h2
              id="about-updates-and-support"
              className="mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted"
            >
              {t("settings:about.updatesAndSupport")}
            </h2>
            <Link
              to="/settings/whats-new"
              className="flex min-h-14 w-full items-center gap-3 py-4 text-base font-medium text-text-primary hover:bg-action-ghost-bgHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
            >
              <Newspaper
                aria-hidden="true"
                className="h-5 w-5 shrink-0 text-text-muted"
              />
              <span className="min-w-0 flex-1">
                {t("settings:about.whatsNew")}
              </span>
              <ForwardChevronIcon
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-text-muted"
              />
            </Link>
            <FeedbackPanel />
          </section>
          <section
            className="mt-4 border-t border-border-subtle pt-4"
            aria-labelledby="about-coming-soon"
          >
            <h2
              id="about-coming-soon"
              className="mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted"
            >
              {t("settings:about.comingSoon")}
            </h2>
            <ul>
              {plannedEntries.map(({ labelKey, icon: Icon }) => (
                <li
                  key={labelKey}
                  className="flex min-h-12 items-center gap-3 py-3 text-sm font-medium text-text-secondary"
                >
                  <Icon
                    aria-hidden="true"
                    className="h-5 w-5 shrink-0 text-text-muted"
                  />
                  <span className="min-w-0">{t(labelKey)}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </main>
    </div>
  );
}
