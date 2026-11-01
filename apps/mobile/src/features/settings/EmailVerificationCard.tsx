import { Pressable, Text, TextInput, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { useEmailVerification } from "@lumoralingo/shared";
import { useMobileTheme } from "../../theme/mobileThemeContext";

interface Props {
  scope: string;
  email: string;
  verified: boolean;
  onVerified: () => Promise<unknown>;
}

export function EmailVerificationCard({
  scope,
  email,
  verified,
  onVerified,
}: Props) {
  const { t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const flow = useEmailVerification({ scope, enabled: !verified, onVerified });
  if (verified || flow.verified) {
    return (
      <Text
        accessibilityLiveRegion="polite"
        className="mb-6 text-status-success-fg"
      >
        {t("auth:verification.verified")}
      </Text>
    );
  }
  if (!flow.visible) return null;
  const busy = flow.pending !== null;
  const failed =
    flow.feedback !== null &&
    flow.feedback !== "sent" &&
    flow.feedback !== "wait";
  return (
    <View
      className="mb-6 rounded-xl border border-border-default bg-surface-card p-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text
        accessibilityRole="header"
        className="mb-2 font-semibold text-text-primary"
      >
        {t("auth:verification.title")}
      </Text>
      <Text className="mb-3 text-text-secondary">
        {t("auth:verification.description", { email })}
      </Text>
      {flow.statusFailed ? (
        <Pressable
          accessibilityRole="button"
          onPress={flow.reload}
          className="min-h-11 justify-center"
        >
          <Text className="font-semibold text-text-primary">
            {t("common:actions.retry")}
          </Text>
        </Pressable>
      ) : (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy || flow.retrySeconds > 0 }}
            disabled={busy || flow.retrySeconds > 0}
            onPress={() => void flow.send()}
            className="mb-3 min-h-11 justify-center rounded-lg border border-border-default px-3"
            style={[
              nativeWindFallbacks.borderDefault,
              { opacity: busy || flow.retrySeconds > 0 ? 0.5 : 1 },
            ]}
          >
            <Text className="font-semibold text-text-primary">
              {flow.pending === "send"
                ? t("common:status.loading")
                : t("auth:verification.send")}
            </Text>
          </Pressable>
          <Text className="mb-1 text-text-secondary">
            {t("auth:verification.codeLabel")}
          </Text>
          <TextInput
            accessibilityLabel={t("auth:verification.codeLabel")}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            maxLength={6}
            value={flow.code}
            onChangeText={flow.setCode}
            editable={!busy}
            onSubmitEditing={() => void flow.confirm()}
            className="mb-3 rounded-lg border border-border-default bg-surface-card px-3 py-3 font-mono text-text-primary"
            style={[
              nativeWindFallbacks.borderDefault,
              {
                color: colors.text.primary,
                writingDirection: "ltr",
                textAlign: "left",
              },
            ]}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy || flow.code.length !== 6 }}
            disabled={busy || flow.code.length !== 6}
            onPress={() => void flow.confirm()}
            className="min-h-11 items-center justify-center rounded-lg bg-action-primary-bg px-3"
            style={{ opacity: busy || flow.code.length !== 6 ? 0.5 : 1 }}
          >
            <Text className="font-semibold text-action-primary-fg">
              {flow.pending === "confirm"
                ? t("common:status.loading")
                : t("auth:verification.confirm")}
            </Text>
          </Pressable>
        </>
      )}
      {flow.feedback && flow.feedback !== "wait" ? (
        <Text
          accessibilityRole={failed ? "alert" : undefined}
          accessibilityLiveRegion="polite"
          className={
            failed ? "mt-3 text-status-error-fg" : "mt-3 text-text-secondary"
          }
        >
          {t(`auth:verification.${flow.feedback}`)}
        </Text>
      ) : null}
      {flow.retrySeconds > 0 ? (
        <Text className="mt-3 text-text-muted">
          {t("auth:verification.wait", { seconds: flow.retrySeconds })}
        </Text>
      ) : null}
    </View>
  );
}
