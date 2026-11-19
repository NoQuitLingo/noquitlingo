import { useNavigate } from "react-router-dom";
import { useI18n } from "@lumoralingo/i18n/react";
import { readReleaseNotes } from "@lumoralingo/shared/release-notes";

import AppTopNav from "../../components/layout/AppTopNav";
import { BackIconButton } from "../../components/ui/BackIconButton";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { navigateBackOr } from "../../utils/navigation";

export default function WhatsNewSettingsPage() {
  const navigate = useNavigate();
  const { locale, t } = useI18n();
  const releases = readReleaseNotes(
    isDesktopRuntime() ? "desktop" : "web",
    locale,
  );

  return (
    <div className="flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary lg:bg-surface-desktopCanvas">
      <AppTopNav activeTab="settings" />
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
        <div className="mx-auto max-w-2xl px-6 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] pt-6 md:p-12">
          <div className="mb-8 flex items-center gap-3">
            <BackIconButton
              label={t("common:actions.back")}
              onClick={() => navigateBackOr(navigate, "/settings/about")}
            />
            <h1 className="min-w-0 font-serif text-3xl font-bold">
              {t("settings:about.whatsNew")}
            </h1>
          </div>
          {releases.length ? (
            <div className="space-y-8">
              {releases.map(({ id, version, highlights }) => (
                <article key={id} className="space-y-3">
                  <h2 className="text-lg font-semibold">
                    {t("settings:screen.version", { version })}
                  </h2>
                  <ul className="list-disc space-y-2 ps-5 leading-relaxed text-text-secondary">
                    {highlights.map((highlight) => (
                      <li key={highlight}>{highlight}</li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          ) : (
            <p className="text-text-secondary">
              {t("settings:about.noReleaseNotes")}
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
