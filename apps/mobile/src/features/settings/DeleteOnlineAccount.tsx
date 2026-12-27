import { useEffect, useRef, useState } from "react";
import { Pressable, View, Text } from "react-native";
import { Info, Trash2 } from "lucide-react-native";
import {
  AuthRuntimeChangedError,
  authService,
  type SocialProvider,
} from "@noquitlingo/api";
import { message } from "@noquitlingo/i18n";
import { useAuthStore } from "@noquitlingo/store";
import { socialSignInErrorKey } from "@noquitlingo/shared";
import { signInWithMobileProvider } from "../auth/mobileProviderSignIn";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { accountDeletionErrorKey } from "@noquitlingo/shared/accounts";
import { useI18n } from "@noquitlingo/i18n/react";
import type { MessageKey } from "@noquitlingo/i18n";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import {
  SettingsActionButton,
  SettingsPasswordDialog,
  SettingsTextField,
} from "./ExpoSettingsControls";

export function DeleteOnlineAccount({
  email,
  server,
  provider,
}: {
  email: string;
  server: string;
  provider?: SocialProvider | null;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const [confirmation, setConfirmation] = useState<{
    scope: string;
    current: () => boolean;
  } | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const providerAttempt = useRef<AbortController | null>(null);
  useEffect(() => () => providerAttempt.current?.abort(), []);
  const close = () => {
    if (!busy) {
      setConfirmation(null);
      setPassword("");
      setError(null);
    }
  };
  const submit = async () => {
    if (
      !confirmation ||
      busy ||
      providerAttempt.current ||
      (!provider && !password)
    )
      return;
    setBusy(true);
    setError(null);
    const controller = new AbortController();
    providerAttempt.current = controller;
    let verifyingProvider = Boolean(provider);
    try {
      if (provider) {
        const user = useAuthStore.getState().user;
        if (!user || !confirmation.current())
          throw new AuthRuntimeChangedError();
        const session = await signInWithMobileProvider(
          server,
          provider,
          controller.signal,
          { expectedUserId: user.id },
        );
        if (!session || controller.signal.aborted || !confirmation.current())
          return;
        await useAuthStore
          .getState()
          .loginWithProvider(session, confirmation.scope);
        verifyingProvider = false;
      }
      // The root auth guard owns navigation when deletion withdraws the session.
      await authService.deleteAccount(
        provider ? null : password,
        confirmation.scope,
        () => !controller.signal.aborted && confirmation.current(),
      );
      setPassword("");
      setConfirmation(null);
    } catch (failure) {
      if (
        !controller.signal.aborted &&
        !(failure instanceof AuthRuntimeChangedError)
      ) {
        if (verifyingProvider)
          showNativeNotice({
            message: message(socialSignInErrorKey(failure)),
            tone: "warning",
            placement: "top",
            dedupeKey: "auth.social.failed",
          });
        else setError(accountDeletionErrorKey(failure));
      }
    } finally {
      providerAttempt.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        className="min-h-11 flex-row items-center gap-3 py-4"
        onPress={() => {
          const scope = authService.getSessionScope();
          if (!scope) return;
          setShowDetails(false);
          setPassword("");
          setError(null);
          setConfirmation({
            scope,
            current: authService.captureLocalAdmissionGuard(),
          });
        }}
      >
        <Trash2 size={18} color={colors.status.error} />
        <Text className="flex-1 text-sm font-medium text-status-error-fg">
          {t("auth:account.delete.action")}
        </Text>
      </Pressable>
      <SettingsPasswordDialog
        visible={confirmation !== null}
        title={t("auth:account.delete.compactTitle")}
        titleAction={
          <Pressable
            accessible
            accessibilityRole="button"
            accessibilityLabel={t("auth:account.delete.detailsAction")}
            accessibilityState={{ expanded: showDetails }}
            className="size-11 shrink-0 items-center justify-center rounded-full"
            onPress={() => setShowDetails((visible) => !visible)}
          >
            <Info
              size={20}
              color={showDetails ? colors.text.primary : colors.text.secondary}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            />
          </Pressable>
        }
        onDismiss={close}
        actions={
          <>
            <SettingsActionButton
              label={t("common:actions.cancel")}
              onPress={close}
              disabled={busy}
              variant="ghost"
            />
            <SettingsActionButton
              label={t(
                busy
                  ? "auth:account.delete.busy"
                  : provider
                    ? "auth:account.delete.signInAndDelete"
                    : "auth:account.delete.action",
              )}
              variant="dangerText"
              loading={busy}
              disabled={busy || (!provider && !password)}
              onPress={() => void submit()}
            />
          </>
        }
      >
        <View className="gap-4">
          <View
            accessible
            accessibilityLabel={t("auth:account.delete.identity", {
              email,
              server,
            })}
            className="gap-1"
          >
            <Text className="text-text-primary font-semibold">{email}</Text>
            <Text className="text-text-muted text-sm">{server}</Text>
          </View>
          <Text className="text-text-primary">
            {t(
              showDetails
                ? "auth:account.delete.message"
                : "auth:account.delete.summary",
            )}
          </Text>
          {showDetails ? (
            <Text className="text-text-muted text-xs">
              {t("auth:account.delete.retention")}
            </Text>
          ) : null}
          {provider ? null : (
            <SettingsTextField
              label={t("auth:account.password.currentPlaceholder")}
              secureTextEntry
              value={password}
              onChangeText={setPassword}
            />
          )}
          {error ? (
            <Text accessibilityRole="alert" className="text-status-error-fg">
              {t(error)}
            </Text>
          ) : null}
        </View>
      </SettingsPasswordDialog>
    </View>
  );
}
