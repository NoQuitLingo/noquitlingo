import { ChevronDown } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  readThirdPartyNotices,
  type LicenseNotice,
} from "@lumoralingo/shared/open-source-licenses";

import AppTopNav from "../../components/layout/AppTopNav";
import { BackIconButton } from "../../components/ui/BackIconButton";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { navigateBackOr } from "../../utils/navigation";

function NoticeRow({ notice }: { notice: LicenseNotice }) {
  return (
    <details className="group">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 py-3 hover:bg-action-ghost-bgHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span className="block font-medium">
            <bdi>{notice.name}</bdi>
          </span>
          <span className="block text-sm text-text-secondary">
            <bdi>{notice.credit}</bdi>
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className="h-4 w-4 shrink-0 text-text-muted group-open:rotate-180"
        />
      </summary>
      <pre
        dir="ltr"
        lang="en"
        className="whitespace-pre-wrap break-words pb-4 font-sans text-sm leading-6 text-text-secondary"
      >
        {notice.text}
      </pre>
    </details>
  );
}

export default function OpenSourceLicensesPage() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const notices = readThirdPartyNotices(isDesktopRuntime() ? "desktop" : "web");

  return (
    <div className="flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary lg:bg-surface-desktopCanvas">
      <AppTopNav activeTab="settings" />
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
        <div className="mx-auto max-w-2xl px-6 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] pt-6 md:p-12">
          <div className="mb-6 flex items-center gap-3">
            <BackIconButton
              label={t("common:actions.back")}
              onClick={() => navigateBackOr(navigate, "/settings/about")}
            />
            <h1 className="min-w-0 font-serif text-3xl font-bold">
              {t("settings:about.openSourceLicenses")}
            </h1>
          </div>
          <section aria-labelledby="selected-third-party-notices">
            <h2
              id="selected-third-party-notices"
              className="mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted"
            >
              {t("settings:about.selectedThirdPartyNotices")}
            </h2>
            {notices.map((notice) => (
              <NoticeRow key={notice.name} notice={notice} />
            ))}
          </section>
        </div>
      </main>
    </div>
  );
}
