import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { CircleAlert, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useEmailVerification } from "@lumoralingo/shared";
import { RegistrationChallenge } from "../../components/auth/RegistrationChallenge";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { useMobileTheme } from "../../theme/mobileThemeContext";

interface Props {
  scope: string;
  email: string;
  verified: boolean;
  required?: boolean;
  presentation?: "card" | "status";
  onVerified: () => Promise<unknown>;
}

export function EmailVerificationStatus(
  props: Omit<Props, "required" | "presentation">,
) {
  return <EmailVerificationCard {...props} presentation="status" />;
}

export function EmailVerificationCard({
  scope,
  email,
  verified,
  required = false,
  presentation = "card",
  onVerified,
}: Props) {
  const { t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const compact = presentation === "status";
  const [open, setOpen] = useState(false);
  const [activated, setActivated] = useState(false);
  const [codeFocused, setCodeFocused] = useState(false);
  const flow = useEmailVerification({
    scope,
    enabled: !verified && (!compact || activated),
    required,
    onVerified,
  });
  const latest = useRef({ flow, scope });
  useLayoutEffect(() => {
    latest.current = { flow, scope };
  }, [flow, scope]);
  const pendingSend = useRef<{ scope: string; current: () => boolean } | null>(
    null,
  );
  const [securityScope, setSecurityScope] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const showingSecurity = securityScope === scope;
  const onToken = useCallback((token: string | null) => {
    const pending = pendingSend.current;
    if (!token || !pending?.current() || pending.scope !== latest.current.scope)
      return;
    pendingSend.current = null;
    setSecurityScope(null);
    void latest.current.flow
      .send(token)
      .finally(() => setAttempt((value) => value + 1));
  }, []);
  if (verified || flow.verified) {
    if (compact) return null;
    return (
      <View className="mb-6">
        <Text
          accessibilityLiveRegion="polite"
          className="text-status-success-fg"
        >
          {t("auth:verification.verified")}
        </Text>
        {required && !verified ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: flow.pending !== null }}
            disabled={flow.pending !== null}
            onPress={flow.reload}
            className="mt-3 min-h-11 items-center justify-center rounded-lg bg-action-primary-bg px-4"
          >
            <Text className="font-semibold text-action-primary-fg">
              {t("common:actions.continue")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  }
  if (!compact && !flow.visible) return null;
  const busy = flow.pending !== null;
  const failed =
    flow.feedback !== null &&
    flow.feedback !== "sent" &&
    flow.feedback !== "wait";
  const sendDisabled =
    busy || showingSecurity || !flow.available || flow.retrySeconds > 0;
  const confirmDisabled =
    busy ||
    flow.code.length !== 6 ||
    flow.confirmRetrySeconds > 0 ||
    flow.feedback === "exhausted";
  if (compact) {
    const enteringCode = flow.challengeSettings !== null && flow.codeActive;
    const submitting = flow.pending === "send" || flow.pending === "confirm";
    const close = () => {
      if (submitting) return;
      pendingSend.current = null;
      setSecurityScope(null);
      setOpen(false);
    };
    return (
      <>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("auth:verification.title")}
          accessibilityState={{ expanded: open }}
          onPress={() => {
            setActivated(true);
            setOpen(true);
          }}
          hitSlop={10}
          className="h-6 w-6 items-center justify-center"
        >
          <CircleAlert color={colors.text.primary} size={18} />
        </Pressable>
        {open ? (
          <NativeBottomSheet
            visible
            onDismiss={close}
            dismissible={!submitting}
            maxDynamicHeightRatio={0.9}
            testID="email-verification-sheet"
          >
            <ScrollView
              keyboardShouldPersistTaps="handled"
              automaticallyAdjustKeyboardInsets
              style={{ flexShrink: 1 }}
              contentContainerStyle={{
                padding: 24,
                paddingBottom: Math.max(insets.bottom, 24),
                gap: 20,
              }}
            >
              <View className="flex-row items-center justify-between gap-3">
                <Text
                  accessibilityRole="header"
                  className="flex-1 text-xl font-semibold text-text-primary"
                >
                  {t("auth:verification.title")}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("common:actions.close")}
                  disabled={submitting}
                  onPress={close}
                  className="h-11 w-11 items-center justify-center"
                  style={{ opacity: submitting ? 0.5 : 1 }}
                >
                  <X color={colors.text.secondary} size={20} />
                </Pressable>
              </View>
              <Text className="text-sm text-text-secondary">{email}</Text>
              {flow.pending === "status" ? (
                <View className="flex-row items-center gap-3">
                  <ActivityIndicator color={colors.text.primary} />
                  <Text
                    accessibilityLiveRegion="polite"
                    className="text-text-muted"
                  >
                    {t("common:status.loading")}
                  </Text>
                </View>
              ) : flow.statusFailed ? (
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
                  {enteringCode ? (
                    <>
                      <View>
                        <Text className="mb-2 text-sm font-medium text-text-primary">
                          {t("auth:verification.codeLabel")}
                        </Text>
                        <View>
                          <View
                            accessible={false}
                            accessibilityElementsHidden
                            importantForAccessibility="no-hide-descendants"
                            className="flex-row gap-2"
                            style={{ direction: "ltr" }}
                          >
                            {Array.from({ length: 6 }, (_, index) => (
                              <View
                                key={index}
                                className="h-14 min-w-0 flex-1 items-center justify-center rounded-lg border bg-surface-card"
                                style={{
                                  borderColor:
                                    codeFocused &&
                                    index === Math.min(flow.code.length, 5)
                                      ? colors.text.primary
                                      : colors.border.default,
                                }}
                              >
                                <Text className="font-mono text-2xl text-text-primary">
                                  {flow.code[index] || ""}
                                </Text>
                              </View>
                            ))}
                          </View>
                          <TextInput
                            accessibilityLabel={t(
                              "auth:verification.codeLabel",
                            )}
                            keyboardType="number-pad"
                            autoComplete="one-time-code"
                            textContentType="oneTimeCode"
                            autoFocus
                            caretHidden
                            maxLength={6}
                            value={flow.code}
                            onChangeText={flow.setCode}
                            editable={!busy}
                            onFocus={() => setCodeFocused(true)}
                            onBlur={() => setCodeFocused(false)}
                            onSubmitEditing={() => {
                              if (!confirmDisabled) void flow.confirm();
                            }}
                            style={{
                              position: "absolute",
                              width: "100%",
                              height: "100%",
                              opacity: 0.02,
                              writingDirection: "ltr",
                            }}
                          />
                        </View>
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ disabled: confirmDisabled }}
                        disabled={confirmDisabled}
                        onPress={() => void flow.confirm()}
                        className="min-h-11 items-center justify-center rounded-xl bg-action-primary-bg px-4 py-3"
                        style={{ opacity: confirmDisabled ? 0.5 : 1 }}
                      >
                        <Text className="font-semibold text-action-primary-fg">
                          {flow.pending === "confirm"
                            ? t("common:status.loading")
                            : t("auth:verification.confirm")}
                        </Text>
                      </Pressable>
                    </>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled: sendDisabled }}
                    disabled={sendDisabled}
                    onPress={() => {
                      if (flow.challengeSettings?.turnstile_required) {
                        pendingSend.current = {
                          scope,
                          current: authService.captureRuntimeGuard(),
                        };
                        setSecurityScope(scope);
                      } else void flow.send();
                    }}
                    className={
                      enteringCode
                        ? "min-h-11 items-center justify-center"
                        : "min-h-11 items-center justify-center rounded-xl bg-action-primary-bg px-4 py-3"
                    }
                    style={{ opacity: sendDisabled ? 0.5 : 1 }}
                  >
                    <Text
                      className={
                        enteringCode
                          ? "text-sm font-medium text-text-secondary"
                          : "font-semibold text-action-primary-fg"
                      }
                    >
                      {flow.pending === "send"
                        ? t("common:status.loading")
                        : flow.retrySeconds > 0
                          ? t("auth:verification.wait", {
                              seconds: flow.retrySeconds,
                            })
                          : t(
                              enteringCode
                                ? "auth:verification.resend"
                                : "auth:verification.send",
                            )}
                    </Text>
                  </Pressable>
                  {showingSecurity && flow.challengeSettings ? (
                    <RegistrationChallenge
                      key={scope}
                      settings={flow.challengeSettings}
                      attempt={attempt}
                      onToken={onToken}
                    />
                  ) : null}
                </>
              )}
              {flow.feedback && flow.feedback !== "wait" ? (
                <Text
                  accessibilityRole={failed ? "alert" : undefined}
                  accessibilityLiveRegion="polite"
                  className={
                    failed
                      ? "text-sm text-status-error-fg"
                      : "text-sm text-text-secondary"
                  }
                >
                  {t(`auth:verification.${flow.feedback}`)}
                </Text>
              ) : null}
              {!flow.available && !busy && !flow.statusFailed ? (
                <View>
                  {flow.feedback !== "unavailable" ? (
                    <Text
                      accessibilityLiveRegion="polite"
                      className="text-sm text-text-secondary"
                    >
                      {t("auth:verification.unavailable")}
                    </Text>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    onPress={flow.reload}
                    className="min-h-11 justify-center"
                  >
                    <Text className="font-semibold text-text-primary">
                      {t("common:actions.retry")}
                    </Text>
                  </Pressable>
                </View>
              ) : null}
              {flow.confirmRetrySeconds > 0 ? (
                <Text className="text-sm text-text-muted">
                  {t("auth:verification.codeWait", {
                    seconds: flow.confirmRetrySeconds,
                  })}
                </Text>
              ) : null}
            </ScrollView>
          </NativeBottomSheet>
        ) : null}
      </>
    );
  }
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
            accessibilityState={{ disabled: sendDisabled }}
            disabled={sendDisabled}
            onPress={() => {
              if (flow.challengeSettings?.turnstile_required) {
                pendingSend.current = {
                  scope,
                  current: authService.captureRuntimeGuard(),
                };
                setSecurityScope(scope);
              } else void flow.send();
            }}
            className="mb-3 min-h-11 justify-center rounded-lg border border-border-default px-3"
            style={[
              nativeWindFallbacks.borderDefault,
              { opacity: sendDisabled ? 0.5 : 1 },
            ]}
          >
            <Text className="font-semibold text-text-primary">
              {flow.pending === "send"
                ? t("common:status.loading")
                : t("auth:verification.send")}
            </Text>
          </Pressable>
          {showingSecurity && flow.challengeSettings ? (
            <>
              <RegistrationChallenge
                key={scope}
                settings={flow.challengeSettings}
                attempt={attempt}
                onToken={onToken}
              />
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  pendingSend.current = null;
                  setSecurityScope(null);
                }}
                className="min-h-11 items-center justify-center"
              >
                <Text className="text-text-secondary">
                  {t("common:actions.cancel")}
                </Text>
              </Pressable>
            </>
          ) : null}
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
            onSubmitEditing={() => {
              if (!confirmDisabled) void flow.confirm();
            }}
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
            accessibilityState={{ disabled: confirmDisabled }}
            disabled={confirmDisabled}
            onPress={() => void flow.confirm()}
            className="min-h-11 items-center justify-center rounded-lg bg-action-primary-bg px-3"
            style={{ opacity: confirmDisabled ? 0.5 : 1 }}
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
      {!flow.available &&
      !busy &&
      !flow.statusFailed &&
      flow.feedback !== "unavailable" ? (
        <Text
          accessibilityLiveRegion="polite"
          className="mt-3 text-text-secondary"
        >
          {t("auth:verification.unavailable")}
        </Text>
      ) : null}
      {!flow.available && !busy && !flow.statusFailed ? (
        <Pressable
          accessibilityRole="button"
          onPress={flow.reload}
          className="min-h-11 justify-center"
        >
          <Text className="font-semibold text-text-primary">
            {t("common:actions.retry")}
          </Text>
        </Pressable>
      ) : null}
      {flow.attemptsRemaining !== undefined && flow.codeActive ? (
        <Text className="mt-3 text-text-muted">
          {t("auth:verification.attempts", {
            remaining: flow.attemptsRemaining,
          })}
        </Text>
      ) : null}
      {flow.retrySeconds > 0 ? (
        <Text className="mt-3 text-text-muted">
          {t("auth:verification.wait", { seconds: flow.retrySeconds })}
        </Text>
      ) : null}
      {flow.confirmRetrySeconds > 0 ? (
        <Text className="mt-3 text-text-muted">
          {t("auth:verification.codeWait", {
            seconds: flow.confirmRetrySeconds,
          })}
        </Text>
      ) : null}
    </View>
  );
}
