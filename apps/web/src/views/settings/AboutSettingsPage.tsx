import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "@lumoralingo/i18n/react";
import AppTopNav from "../../components/layout/AppTopNav";
import { BackIconButton } from "../../components/ui/BackIconButton";
import { getDesktopRuntimeInfo } from "../../utils/desktopBridge";
import { navigateBackOr } from "../../utils/navigation";
import { FeedbackPanel } from "./FeedbackPanel";

export default function AboutSettingsPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [version, setVersion] = useState<string>();

  useEffect(() => {
    let active = true;
    void getDesktopRuntimeInfo()
      .then((info) => {
        if (active) setVersion(info?.appVersion);
      })
      .catch(() => {
        // Desktop metadata is optional and must not block About.
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary lg:bg-surface-desktopCanvas">
      <AppTopNav activeTab="settings" />
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
        <div className="mx-auto max-w-3xl space-y-6 px-6 pt-6 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:p-12">
          <div className="flex items-center gap-3">
            <BackIconButton
              label={t("settings:screen.backToSettings")}
              onClick={() => navigateBackOr(navigate, "/settings")}
            />
            <h1 className="font-serif text-2xl font-bold">
              {t("settings:screen.categories.about")}
            </h1>
          </div>
          <div className="space-y-1">
            <p className="font-semibold">{t("common:appName")}</p>
            {version ? (
              <p className="text-sm text-text-secondary">
                {t("settings:screen.version", { version })}
              </p>
            ) : null}
          </div>
          <FeedbackPanel />
        </div>
      </main>
    </div>
  );
}
