import { useSyncExternalStore } from "react";
import { BrowserRouter, MemoryRouter, Route, Routes } from "react-router-dom";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  isNativePdfSessionActive,
  subscribeNativePdfSession,
} from "../../lib/nativePdfSession";
import MobilePdfReaderView from "./MobilePdfReaderView";

/** The native host already owns account admission. Do not mount the browser's
 * AuthProvider, account picker, analytics uploader, or unrelated background jobs. */
export default function NativePdfReaderApp() {
  const { t } = useI18n();
  const active = useSyncExternalStore(
    subscribeNativePdfSession,
    isNativePdfSessionActive,
  );
  if (!active) return <div role="alert">{t("content:pdf.sessionExpired")}</div>;
  const routes = (
    <Routes>
      <Route path="/mobile-pdf/:itemId" element={<MobilePdfReaderView />} />
    </Routes>
  );
  // Inline WebViews have no navigable server document. Use exactly the path
  // already admitted by nativePdfSession, without writing browser history.
  return import.meta.env.MODE === "native-pdf" ? (
    <MemoryRouter initialEntries={[window.location.pathname]}>
      {routes}
    </MemoryRouter>
  ) : (
    <BrowserRouter>{routes}</BrowserRouter>
  );
}
