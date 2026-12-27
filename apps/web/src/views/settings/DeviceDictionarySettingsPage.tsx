import { Navigate, Link } from "react-router-dom";
import { useI18n } from "@noquitlingo/i18n/react";
import { DeviceDictionarySettings } from "./DeviceDictionarySettings";
/** A capability-scoped device-only recovery route, not an auth bypass into
 * account/server settings. No remote-source discovery is mounted here. */
export default function DeviceDictionarySettingsPage() {
  const { t } = useI18n();
  if (window.noQuitLingoDesktop?.localDictionaries?.available !== true)
    return <Navigate to="/login" replace />;
  return (
    <main className="h-full overflow-y-auto bg-surface-canvas px-4 py-6 text-text-primary">
      <div className="mx-auto max-w-3xl">
        <Link
          to="/nav"
          className="mb-4 inline-flex rounded-md px-2 py-1 text-sm text-text-secondary hover:bg-action-ghost-bgHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          {t("common:actions.back")}
        </Link>
        <DeviceDictionarySettings />
      </div>
    </main>
  );
}
