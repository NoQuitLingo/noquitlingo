import { useState } from "react";
import { Pressable, View, Text } from "react-native";
import { Trash2 } from "lucide-react-native";
import { useRouter } from "expo-router";
import { authService } from "@lumoralingo/api";
import { accountDeletionErrorKey } from "@lumoralingo/shared/accounts";
import { useI18n } from "@lumoralingo/i18n/react";
import type { MessageKey } from "@lumoralingo/i18n";
import { readMobileAccountRegistry } from "../../lib/platform-init";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import {
  SettingsActionButton,
  SettingsPasswordDialog,
  SettingsTextField,
} from "./ExpoSettingsControls";

export function DeleteOnlineAccount({
  email,
  server,
}: {
  email: string;
  server: string;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const router = useRouter();
  const [confirmation, setConfirmation] = useState<{
    scope: string;
    current: () => boolean;
  } | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const close = () => {
    if (!busy) {
      setConfirmation(null);
      setPassword("");
      setError(null);
    }
  };
  const submit = async () => {
    if (!confirmation || busy || !password) return;
    setBusy(true);
    setError(null);
    try {
      await authService.deleteAccount(
        password,
        confirmation.scope,
        confirmation.current,
      );
      setPassword("");
      setConfirmation(null);
      if (!(await readMobileAccountRegistry()).activeAccountId)
        router.replace("/auth/login");
    } catch (failure) {
      setError(accountDeletionErrorKey(failure));
    } finally {
      setBusy(false);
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
        title={t("auth:account.delete.title")}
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
                  : "auth:account.delete.action",
              )}
              variant="danger"
              loading={busy}
              disabled={busy || !password}
              onPress={() => void submit()}
            />
          </>
        }
      >
        <View className="gap-4">
          <Text className="text-text-primary font-semibold">
            {t("auth:account.delete.identity", { email, server })}
          </Text>
          <Text className="text-text-primary">
            {t("auth:account.delete.message")}
          </Text>
          <Text className="text-text-muted text-xs">
            {t("auth:account.delete.retention")}
          </Text>
          <SettingsTextField
            label={t("auth:account.password.currentPlaceholder")}
            secureTextEntry
            value={password}
            onChangeText={setPassword}
          />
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
