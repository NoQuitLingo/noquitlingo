import { Navigate, Link } from "react-router-dom";
import { useI18n } from "@lumoralingo/i18n/react";
import { DeviceDictionarySettings } from "./DeviceDictionarySettings";
/** A capability-scoped device-only recovery route, not an auth bypass into
 * account/server settings. No remote-source discovery is mounted here. */
export default function DeviceDictionarySettingsPage() {
  const { t } = useI18n();
  if (window.lumoraDesktop?.localDictionaries?.available !== true)
    return <Navigate to="/login" replace />;
  return (
    <main className="h-full overflow-y-auto bg-surface-canvas p-4 text-text-primary">
      <Link to="/nav" className="mb-3 inline-block">
        {t("common:actions.back")}
      </Link>
      <DeviceDictionarySettings />
    </main>
  );
}
