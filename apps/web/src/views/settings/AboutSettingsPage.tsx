import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "@noquitlingo/i18n/react";
import AppTopNav from "../../components/layout/AppTopNav";
import { BackIconButton } from "../../components/ui/BackIconButton";
import {
  getDesktopRuntimeInfo,
  isDesktopRuntime,
} from "../../utils/desktopBridge";
import { navigateBackOr } from "../../utils/navigation";
import { AboutLegalFooter, AboutSettingsContent } from "./AboutSettingsContent";

export default function AboutSettingsPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const desktop = isDesktopRuntime();
  const [desktopVersion, setDesktopVersion] = useState<string>();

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

  return (
    <div className="flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary lg:bg-surface-desktopCanvas">
      <AppTopNav activeTab="settings" />
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
        <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-6 pt-6 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:p-12">
          <div className="mb-8 flex items-center gap-3">
            <BackIconButton
              label={t("settings:screen.backToSettings")}
              onClick={() => navigateBackOr(navigate, "/settings")}
            />
            <h1 className="min-w-0 font-serif text-3xl font-bold">
              {t("settings:screen.categories.about")}
            </h1>
          </div>
          <AboutSettingsContent
            desktop={desktop}
            desktopVersion={desktopVersion}
          />
          <AboutLegalFooter className="mt-auto pt-10" />
        </div>
      </main>
    </div>
  );
}
