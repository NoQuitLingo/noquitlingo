import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { I18nProvider, useI18n } from "@lumoralingo/i18n/react";
import "@lumoralingo/ui-tokens/generated/css";
import "./index.css";
import { initializeAuthBaseUrlFromStorage } from "./api/auth";
import LogErrorBoundary from "./components/LogErrorBoundary";
import { ToastProvider } from "./components/ui/Toast";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { DesktopRuntimeProvider } from "./context/DesktopRuntimeContext";
import { initializeWebI18n } from "./i18n/webI18n";
import { initializeWebThemeFromStorage } from "./theme";
import { providerReturnReceipt } from "./views/auth/browserProviderSignIn";
import ExtensionAuthorizationPage from "./views/auth/ExtensionAuthorizationPage";
import {
  EXTENSION_AUTH_PATH,
  extensionAuthorizationPath,
  extensionContinuation,
} from "./views/auth/extensionAuthorization";
import LoginPage from "./views/auth/LoginPage";

// eslint-disable-next-line react-refresh/only-export-components -- This bootstrap owns its React root.
function ExtensionLoginRoute() {
  const { search, hash } = useLocation();
  const { loading } = useAuth();
  const { t } = useI18n();
  const continuation = extensionContinuation(search);
  if (
    !(continuation ? continuation.transaction : providerReturnReceipt(hash))
  ) {
    return (
      <Navigate
        to={continuation?.path ?? extensionAuthorizationPath("")}
        replace
      />
    );
  }
  if (loading) {
    return (
      <p role="status" className="p-4 text-center">
        {t("common:status.loading")}
      </p>
    );
  }
  return <LoginPage signInOnly />;
}

async function bootstrapExtensionAuth() {
  initializeWebThemeFromStorage();
  const { runtime } = await initializeWebI18n({ includeManifest: false });
  initializeAuthBaseUrlFromStorage();
  const root = document.getElementById("root");
  if (!root) throw new Error("Root element '#root' not found");

  // Do not import App or initializeBrowserRuntime: this origin has no dashboard
  // routes, app background work, or service worker.
  createRoot(root).render(
    <StrictMode>
      <I18nProvider runtime={runtime}>
        <LogErrorBoundary>
          <ToastProvider>
            <DesktopRuntimeProvider>
              <AuthProvider sameOriginOnly>
                <BrowserRouter>
                  <Routes>
                    <Route path="/login" element={<ExtensionLoginRoute />} />
                    <Route
                      path={EXTENSION_AUTH_PATH}
                      element={<ExtensionAuthorizationPage />}
                    />
                  </Routes>
                </BrowserRouter>
              </AuthProvider>
            </DesktopRuntimeProvider>
          </ToastProvider>
        </LogErrorBoundary>
      </I18nProvider>
    </StrictMode>,
  );
}

void bootstrapExtensionAuth();
