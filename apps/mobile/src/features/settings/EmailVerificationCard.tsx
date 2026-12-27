import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { CircleAlert, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { authService } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import { useEmailVerification, useRetryCountdown } from "@noquitlingo/shared";
import { RegistrationChallenge } from "../../components/auth/RegistrationChallenge";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { ReadFailureRow } from "../../components/ui/ReadFailureRow";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import {
  dismissNativeNotice,
  showNativeNotice,
} from "../../components/ui/nativeNotice";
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
  const [refreshingProfile, setRefreshingProfile] = useState(false);
  const current = authService.captureRuntimeGuard();
  const refreshProfile = async () => {
    if (!current()) return;
    setOpen(false);
    setRefreshingProfile(true);
    try {
      await onVerified();
    } catch {
      // A refresh can reject or resolve with a stale profile. Trust the prop.
    } finally {
      setRefreshingProfile(false);
    }
  };
  const flow = useEmailVerification({
    scope,
    enabled: !verified && (!compact || activated),
    required,
    onVerified: refreshProfile,
  });
  const profilePending = refreshingProfile || flow.pending !== null;
  const notice = useRef<number | undefined>(undefined);
  const clearNotice = useCallback(() => {
    if (notice.current !== undefined) dismissNativeNotice(notice.current);
    notice.current = undefined;
  }, []);
  const failure =
    compact && flow.verified && !verified && !profilePending
      ? "auth:verification.profileRefreshFailed"
      : !flow.statusFailed && flow.feedback === "failed"
        ? "auth:verification.failedNotice"
        : flow.feedback === "unavailable"
          ? "auth:verification.unavailable"
          : null;
  useEffect(() => {
    if (!failure) return;
    notice.current = showNativeNotice({
      message: { id: failure },
      tone: "warning",
    });
    return clearNotice;
  }, [clearNotice, failure, scope]);
  const latest = useRef({ flow, scope });
  useLayoutEffect(() => {
    latest.current = { flow, scope };
  }, [flow, scope]);
  const pendingSend = useRef<{ scope: string; current: () => boolean } | null>(
    null,
  );
  const [check, setCheck] = useState<{
    scope: string;
    blocked: boolean;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { retrySeconds: resendWait, wait: delayResend } =
    useRetryCountdown(scope);
  // Dismissing the sheet cancels the widget, not the server's resend wait.
  const resendReport = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => resendReport.current?.abort(),
    [scope, verified, flow.verified],
  );
  const reportResendFailure = useCallback(() => {
    const pending = pendingSend.current;
    if (!pending?.current() || pending.scope !== scope) return;
    resendReport.current?.abort();
    const controller = new AbortController();
    resendReport.current = controller;
    void authService.reportSecurityFailure(controller.signal).then(
      ({ retry_after_seconds }) => {
        if (!controller.signal.aborted && pending.current())
          delayResend(retry_after_seconds);
      },
      () => undefined, // Keep the local wait if the report cannot connect.
    );
  }, [delayResend, scope]);
  const clearChallenge = useCallback(() => {
    pendingSend.current = null;
    setCheck(null);
  }, []);
  const restoreCode = useCallback(
    (seconds: number) => {
      pendingSend.current = null;
      delayResend(seconds);
      setCheck({ scope, blocked: true });
    },
    [delayResend, scope],
  );
  const checking =
    check?.scope === scope &&
    flow.available &&
    flow.challengeSettings?.turnstile_required === true;
  const showingSecurity = checking && !check.blocked;
  useLayoutEffect(() => {
    if (check && (!checking || (check.blocked && !resendWait)))
      clearChallenge();
  }, [clearChallenge, checking, check, resendWait]);
  const onToken = useCallback((token: string | null) => {
    const pending = pendingSend.current;
    if (!token || !pending?.current() || pending.scope !== latest.current.scope)
      return;
    pendingSend.current = null;
    setCheck(null);
    void latest.current.flow
      .send(token)
      .finally(() => setAttempt((value) => value + 1));
  }, []);
  if (verified && !required) return null;
  if (verified || flow.verified) {
    // Once the server confirms, the only remaining action is a profile read.
    if (compact) {
      return (
        <RetryIconButton
          accessibilityLabel={t("common:actions.refresh")}
          busy={profilePending}
          onPress={refreshProfile}
        />
      );
    }
    return (
      <View className="mb-6 min-h-11 items-center justify-center">
        {verified || profilePending ? (
          <ActivityIndicator
            color={colors.text.secondary}
            accessibilityLabel={t("common:status.loading")}
          />
        ) : (
          <ReadFailureRow
            variant="screen"
            message={t("auth:verification.profileRefreshFailed")}
            onRetry={refreshProfile}
            retryAccessibilityLabel={t("common:actions.refresh")}
          />
        )}
      </View>
    );
  }
  if (!compact && !required && !flow.visible) return null;
  const busy = flow.pending !== null;
  const enteringCode =
    !showingSecurity && flow.challengeSettings !== null && flow.codeActive;
  const seconds = Math.max(flow.retrySeconds, resendWait);
  const sendPending =
    (!flow.challengeSettings && !flow.statusFailed) || flow.pending === "send";
  const sendDisabled =
    busy || sendPending || (flow.available && (showingSecurity || seconds > 0));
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
        : seconds > 0
          ? t(
              enteringCode
                ? "auth:verification.resendIn"
                : "auth:verification.wait",
              { seconds },
            )
          : t(
              enteringCode
                ? "auth:verification.resend"
                : "auth:verification.send",
            );
  const requestCode = () => {
    clearNotice();
    if (!flow.available) {
      clearChallenge();
      flow.reload();
    } else if (flow.challengeSettings?.turnstile_required) {
      pendingSend.current = {
        scope,
        current: authService.captureRuntimeGuard(),
      };
      setCheck({ scope, blocked: false });
    } else void flow.send();
  };
  const invalidCode = enteringCode && flow.feedback === "invalid";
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
              autoFocus={compact && !resendWait}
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
                // Some Android devices paint transparent input text over the boxes.
                // Keep the iOS hit target opaque and the Android input focusable.
                opacity: Platform.OS === "android" ? 0.001 : 1,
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
              textBreakStrategy="balanced"
              className="mt-2 text-sm font-medium text-status-error-fg"
            >
              {codeError}
            </Text>
          ) : null}
        </View>
      ) : null}
      {flow.feedback === "exhausted" && !showingSecurity ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          textBreakStrategy="balanced"
          className="text-sm text-status-error-fg"
        >
          {t("auth:verification.exhausted")}
        </Text>
      ) : null}
      {!showingSecurity ? (
        <View className="gap-1">
          {enteringCode ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: confirmDisabled }}
              disabled={confirmDisabled}
              onPress={() => void flow.confirm()}
              className="min-h-11 items-center justify-center rounded-xl px-4 py-3"
              style={{
                backgroundColor: confirmDisabled
                  ? colors.surface.subtle
                  : colors.action.primaryBg,
              }}
            >
              <Text
                className="text-center font-semibold"
                style={{
                  color: confirmDisabled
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
          ) : null}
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
              backgroundColor: enteringCode
                ? undefined
                : sendDisabled
                  ? colors.surface.subtle
                  : colors.action.primaryBg,
            }}
          >
            <Text
              accessibilityLiveRegion={
                sendPending || !flow.available ? "polite" : "none"
              }
              className={
                enteringCode
                  ? "text-center text-sm font-medium"
                  : "text-center font-semibold"
              }
              style={{
                color: sendDisabled
                  ? colors.text.secondary
                  : enteringCode
                    ? colors.text.primary
                    : colors.action.primaryFg,
              }}
            >
              {sendLabel}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {flow.available &&
      flow.challengeSettings?.turnstile_required &&
      (checking || (!enteringCode && !sendDisabled)) ? (
        <RegistrationChallenge
          key={scope}
          settings={flow.challengeSettings}
          attempt={attempt}
          onToken={onToken}
          preflightOnly={!showingSecurity}
          onResendWait={flow.codeActive ? restoreCode : undefined}
          reportFailure={
            compact && flow.codeActive ? reportResendFailure : undefined
          }
          onCancelSend={clearChallenge}
        />
      ) : null}
    </>
  );
  if (compact) {
    const submitting = flow.pending === "send" || flow.pending === "confirm";
    const close = () => {
      if (submitting) return;
      clearNotice();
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
            maxDynamicHeightRatio={Platform.OS === "android" ? 0.65 : 0.9}
            testID="email-verification-sheet"
          >
            <ScrollView
              keyboardShouldPersistTaps="handled"
              automaticallyAdjustKeyboardInsets
              style={{ flexShrink: 1, flexGrow: 0 }}
              contentContainerStyle={{
                paddingTop: Platform.OS === "ios" ? 20 : 0,
                paddingHorizontal: 24,
                paddingBottom: Math.max(insets.bottom, 24),
                gap: 20,
              }}
            >
              <View className="gap-1">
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
              </View>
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
