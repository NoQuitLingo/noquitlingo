import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { CircleAlert, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { authService } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import { useEmailVerification } from "@noquitlingo/shared";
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
  const { colors } = useMobileTheme();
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
  const showingSecurity =
    securityScope === scope &&
    flow.available &&
    flow.challengeSettings?.turnstile_required === true;
  useLayoutEffect(() => {
    if (!showingSecurity && securityScope !== null) {
      pendingSend.current = null;
      setSecurityScope(null);
    }
  }, [showingSecurity, securityScope]);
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
        {required && !verified && !flow.pending ? (
          <Pressable
            accessibilityRole="button"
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
  if (!compact && !required && !flow.visible) return null;
  const busy = flow.pending !== null;
  // A resend must not race confirmation of the old code. Keep its draft in
  // the flow so that cancelling the check restores the original input.
  const enteringCode =
    !showingSecurity && flow.challengeSettings !== null && flow.codeActive;
  const sendPending =
    (!flow.challengeSettings && !flow.statusFailed) || flow.pending === "send";
  const sendDisabled =
    busy ||
    sendPending ||
    (flow.available && (showingSecurity || flow.retrySeconds > 0));
  const sendLabel = sendPending
    ? t(
        flow.pending === "send"
          ? "auth:verification.sending"
          : "common:status.loading",
      )
    : flow.statusFailed
      ? t("auth:verification.checkStatus")
      : !flow.available
        ? t("auth:verification.sendUnavailable")
        : flow.retrySeconds > 0
          ? t(
              enteringCode
                ? "auth:verification.resendIn"
                : "auth:verification.wait",
              { seconds: flow.retrySeconds },
            )
          : t(
              enteringCode
                ? "auth:verification.resend"
                : "auth:verification.send",
            );
  const clearChallenge = () => {
    pendingSend.current = null;
    setSecurityScope(null);
  };
  const requestCode = () => {
    if (!flow.available) {
      clearChallenge();
      flow.reload();
    } else if (flow.challengeSettings?.turnstile_required) {
      pendingSend.current = {
        scope,
        current: authService.captureRuntimeGuard(),
      };
      setSecurityScope(scope);
    } else void flow.send();
  };
  const feedback =
    !flow.statusFailed && flow.feedback !== "wait" && flow.feedback !== "sent"
      ? flow.feedback
      : null;
  const invalidCode = enteringCode && feedback === "invalid";
  const codeError = invalidCode
    ? flow.attemptsRemaining !== undefined &&
      flow.attemptsRemaining > 0 &&
      flow.attemptsRemaining < 3
      ? t("auth:verification.incorrect", { remaining: flow.attemptsRemaining })
      : t("auth:verification.invalid")
    : null;
  const waitingToConfirm = flow.confirmRetrySeconds > 0;
  const isolatedEmail = "\u2068" + email + "\u2069";
  const confirmDisabled =
    busy ||
    flow.code.length !== 6 ||
    waitingToConfirm ||
    flow.feedback === "exhausted";
  const form = (
    <>
      {enteringCode ? (
        <>
          <View>
            <Text className="mb-2 text-sm font-medium text-text-primary">
              {t("auth:verification.sent")}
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
                      borderColor: invalidCode
                        ? colors.status.error
                        : codeFocused && index === Math.min(flow.code.length, 5)
                          ? colors.text.primary
                          : colors.border.strong,
                    }}
                  >
                    <Text className="font-mono text-2xl text-text-primary">
                      {flow.code[index] || ""}
                    </Text>
                  </View>
                ))}
              </View>
              <TextInput
                accessibilityLabel={t("auth:verification.codeLabel")}
                accessibilityHint={codeError ?? undefined}
                keyboardType="number-pad"
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
                autoFocus={compact}
                caretHidden
                selectionColor="transparent"
                selection={
                  invalidCode
                    ? { start: 0, end: flow.code.length }
                    : { start: flow.code.length }
                }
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
                  color: "transparent",
                  backgroundColor: "transparent",
                  writingDirection: "ltr",
                }}
              />
            </View>
            {codeError ? (
              <Text
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                className="mt-2 text-sm font-medium text-status-error-fg"
              >
                {codeError}
              </Text>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: confirmDisabled }}
            disabled={confirmDisabled}
            onPress={() => void flow.confirm()}
            className="min-h-11 items-center justify-center rounded-xl px-4 py-3"
            style={{
              backgroundColor: waitingToConfirm
                ? colors.surface.subtle
                : colors.action.primaryBg,
              opacity: confirmDisabled && !waitingToConfirm ? 0.5 : 1,
            }}
          >
            <Text
              className="text-center font-semibold"
              style={{
                color: waitingToConfirm
                  ? colors.text.secondary
                  : colors.action.primaryFg,
              }}
            >
              {flow.pending === "confirm"
                ? t("common:status.loading")
                : waitingToConfirm
                  ? t("auth:verification.wait", {
                      seconds: flow.confirmRetrySeconds,
                    })
                  : t("auth:verification.confirm")}
            </Text>
          </Pressable>
        </>
      ) : null}
      {flow.available &&
      flow.challengeSettings?.turnstile_required &&
      (showingSecurity || (!enteringCode && !sendDisabled)) ? (
        <RegistrationChallenge
          key={scope}
          settings={flow.challengeSettings}
          attempt={attempt}
          onToken={onToken}
          preflightOnly={!showingSecurity}
          resending={flow.codeActive}
          onCancelSend={clearChallenge}
        />
      ) : null}
      {!showingSecurity ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={sendLabel}
          accessibilityState={{ disabled: sendDisabled, busy: sendPending }}
          disabled={sendDisabled}
          onPress={requestCode}
          className={
            enteringCode
              ? "min-h-11 items-center justify-center"
              : "min-h-12 items-center justify-center rounded-xl px-4 py-3"
          }
          style={{
            backgroundColor: enteringCode ? undefined : colors.action.primaryBg,
            opacity: sendDisabled && !enteringCode ? 0.55 : 1,
          }}
        >
          <Text
            accessibilityLiveRegion={
              sendPending || !flow.available ? "polite" : "none"
            }
            className="text-center font-semibold"
            style={{
              color: enteringCode
                ? colors.text.secondary
                : colors.action.primaryFg,
            }}
          >
            {sendLabel}
          </Text>
        </Pressable>
      ) : null}
      {feedback && !codeError && !showingSecurity ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="text-sm text-status-error-fg"
        >
          {t(`auth:verification.${feedback}`)}
        </Text>
      ) : null}
    </>
  );
  if (compact) {
    const submitting = flow.pending === "send" || flow.pending === "confirm";
    const close = () => {
      if (submitting) return;
      clearChallenge();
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
              <Text className="text-sm text-text-secondary">
                {isolatedEmail}
              </Text>
              {form}
            </ScrollView>
          </NativeBottomSheet>
        ) : null}
      </>
    );
  }
  return (
    <View className="mb-6 gap-5">
      <View className="gap-2">
        <Text
          accessibilityRole="header"
          className="text-2xl font-semibold text-text-primary"
        >
          {t("auth:verification.title")}
        </Text>
        <Text className="text-base text-text-secondary">
          {required
            ? isolatedEmail
            : t("auth:verification.description", { email: isolatedEmail })}
        </Text>
      </View>
      {form}
    </View>
  );
}
