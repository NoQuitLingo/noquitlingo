import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Keyboard,
  Linking,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { Camera, CameraView } from "expo-camera";
import { Redirect, useIsFocused, useNavigation, useRouter } from "expo-router";
import {
  Keyboard as KeyboardIcon,
  ScanQrCode,
  Unlink,
} from "lucide-react-native";
import {
  ApiError,
  authService,
  extensionPairing,
  type ExtensionDevice,
} from "@noquitlingo/api";
import { message, type MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useAuthStore } from "@noquitlingo/store";

import { AuthMethodDivider } from "../../components/auth/AuthMethodDivider";
import { ChromeText as Text } from "../../components/ui/ChromeText";
import { HeaderBackButton } from "../../components/ui/HeaderBackButton";
import { NativeNoticeCard } from "../../components/ui/NativeNoticeHost";
import { ReadFailureRow } from "../../components/ui/ReadFailureRow";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { useMobileWindowBottomInset } from "../../lib/mobileWindowInsets";
import {
  MobileTabScreen,
  useTabScrollPadding,
} from "../../navigation/MobileTabScreen";
import {
  createThemedStyles,
  useMobileTheme,
  useThemedStyles,
} from "../../theme";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../utils/mobileActionFailure";
import { useAssistantSettingsDockClearance } from "../voice/mobileLiveAssistantEntry";
import { SettingsActionButton } from "./ExpoSettingsControls";
import {
  captureExtensionAccount,
  displayPairingCode,
  readPairingQr,
  type ExtensionAccount,
} from "./extension-pairing";

function subscribeAccount(notify: () => void) {
  const unsubscribe = useAuthStore.subscribe(notify);
  const retire = authService.subscribeRuntimeRetirement(notify);
  return () => {
    unsubscribe();
    retire();
  };
}

const unavailable = () => false;

export default function ExtensionSettingsScreen() {
  const focused = useIsFocused();
  const [account] = useState(captureExtensionAccount);
  const admitted = useSyncExternalStore(
    subscribeAccount,
    account?.current ?? unavailable,
  );
  if (!focused) return null;
  if (!account || !admitted) return <Redirect href="/settings/account" />;
  return <ExtensionSettings account={account} />;
}

function ExtensionHeading({ children }: { children: string }) {
  return (
    <Text
      accessibilityRole="header"
      className="text-3xl font-serif font-bold text-text-primary"
    >
      {children}
    </Text>
  );
}

function ExtensionSettings({ account }: { account: ExtensionAccount }) {
  const { t } = useI18n();
  const router = useRouter();
  const { surfaces } = useMobileTheme();
  const inset = useMobileWindowBottomInset();
  const clearance = useAssistantSettingsDockClearance();
  const paddingBottom = useTabScrollPadding(Math.max(inset + 24, clearance));
  const [entry, setEntry] = useState<"choose" | "manual" | null>(null);
  const goBack = useCallback(() => {
    if (entry) setEntry(entry === "manual" ? "choose" : null);
    else if (router.canGoBack()) router.back();
    else router.replace("/settings/account");
  }, [entry, router]);
  useEffect(() => {
    if (!entry) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        goBack();
        return true;
      },
    );
    return () => subscription.remove();
  }, [entry, goBack]);

  return (
    <MobileTabScreen testID="settings-screen-extensions">
      <ScrollView
        style={surfaces.pageBackground}
        contentContainerClassName="px-6 pt-6 gap-5"
        contentContainerStyle={{ paddingBottom }}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
      >
        <HeaderBackButton
          accessibilityLabel={t("common:actions.back")}
          className="self-start -ms-2"
          onPress={goBack}
        />
        {!entry ? (
          <ExtensionHeading>{t("auth:extension.title")}</ExtensionHeading>
        ) : null}
        <ConnectedExtensions
          account={account}
          entry={entry}
          setEntry={setEntry}
        />
      </ScrollView>
    </MobileTabScreen>
  );
}

// Close the same-tick double-tap window. Native dialogs and responses lose
// their owner on back, blur, account replacement or credential expiry.
function useExtensionAction(account: ExtensionAccount) {
  const navigation = useNavigation();
  const visit = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    visit.current = controller;
    return () => controller.abort();
  }, []);

  async function run(
    name: string,
    failureKey: MessageKey,
    action: (current: () => boolean, signal: AbortSignal) => Promise<void>,
  ) {
    const signal = visit.current?.signal;
    if (!signal || pending.current) return;
    const current = () =>
      !signal.aborted && navigation.isFocused() && account.current();
    if (!current()) return;
    pending.current = true;
    setBusy(name);
    try {
      await action(current, signal);
    } catch (error) {
      if (!current()) return;
      const feedback = getMobileActionFailureFeedback(
        error,
        { messageDescriptor: message(failureKey) },
        { operation: "settings.extensions.change" },
      );
      showNativeNotice({
        message: feedback.messageDescriptor,
        tone: "warning",
      });
    } finally {
      pending.current = false;
      if (current()) setBusy(null);
    }
  }
  return { busy, run };
}

function ConnectedExtensions({
  account,
  entry,
  setEntry,
}: {
  account: ExtensionAccount;
  entry: "choose" | "manual" | null;
  setEntry: (value: "choose" | "manual" | null) => void;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const { busy, run } = useExtensionAction(account);
  const [devices, setDevices] = useState<ExtensionDevice[] | "failed" | null>(
    null,
  );
  const [awaitingClaimUntil, setAwaitingClaimUntil] = useState(0);
  const [reminderDismissed, setReminderDismissed] = useState(false);
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setActive(state === "active");
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!active || entry || busy || !account.current()) return;
    if (devices !== null && !awaitingClaimUntil) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      if (!live || !account.current()) return;
      try {
        const list = await extensionPairing.devices();
        if (!live || !account.current()) return;
        if (awaitingClaimUntil && Array.isArray(devices)) {
          const known = new Set(devices.map((d) => d.id));
          if (list.some(({ id }) => !known.has(id))) {
            setAwaitingClaimUntil(0);
            showNativeNotice({
              message: message("auth:extension.connected"),
              tone: "success",
            });
          } else if (Date.now() >= awaitingClaimUntil) {
            setAwaitingClaimUntil(0);
          }
        }
        setDevices(list);
      } catch (error) {
        if (!live || !account.current()) return;
        // Keep the last usable list if a background poll fails transiently.
        const remaining = awaitingClaimUntil - Date.now();
        if (remaining > 0) {
          timer = setTimeout(load, Math.min(remaining, 5000));
          return;
        }
        reportMobileActionFailure(error, {
          operation: "settings.extensions.load",
        });
        setAwaitingClaimUntil(0);
        setDevices("failed");
      }
    }
    // Approval isn't a session. Recheck only while the browser can still
    // claim the code, without polling in the background or during revocation.
    const delay = awaitingClaimUntil - Date.now();
    if (delay > 0) timer = setTimeout(load, Math.min(delay, 5000));
    else void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [account, active, awaitingClaimUntil, busy, entry, devices]);

  function revoke(id: string, date: string) {
    void run(id, "auth:extension.revokeFailed", async (current, signal) => {
      const confirmed = await confirmNativeDialog({
        title: message("auth:extension.revokeTitle"),
        message: message("auth:extension.revokeMessage", { date }),
        confirmLabel: message("auth:extension.revoke"),
        role: "destructive",
        signal,
      });
      if (!confirmed || !current()) return;
      await extensionPairing.revoke(id);
      if (!current()) return;
      setDevices((list) =>
        Array.isArray(list) ? list.filter((item) => item.id !== id) : list,
      );
      showNativeNotice({
        message: message("auth:extension.revoked"),
        tone: "success",
      });
    });
  }

  // A successful initial read gives us the baseline for detecting a new session.
  if (devices === null)
    return <ActivityIndicator color={colors.text.secondary} />;
  if (devices === "failed") {
    return (
      <ReadFailureRow
        variant="footer"
        message={t("auth:extension.loadFailed")}
        retryAccessibilityLabel={t("auth:extension.reload")}
        onRetry={() => setDevices(null)}
      />
    );
  }
  if (entry) {
    return (
      <ConnectExtension
        key={entry}
        account={account}
        manual={entry === "manual"}
        onManual={() => setEntry("manual")}
        onDone={(deadline) => {
          setReminderDismissed(false);
          setAwaitingClaimUntil(deadline);
          setEntry(null);
        }}
      />
    );
  }

  return (
    <>
      {awaitingClaimUntil > 0 && !reminderDismissed ? (
        <NativeNoticeCard
          notice={{ message: message("auth:extension.approved") }}
          onPress={() => setReminderDismissed(true)}
        />
      ) : (
        <SettingsActionButton
          label={t("auth:extension.connect")}
          variant="primary"
          disabled={busy !== null}
          onPress={() => {
            setAwaitingClaimUntil(0);
            setEntry("choose");
          }}
        />
      )}
      {!devices.length && !awaitingClaimUntil ? (
        <Text className="text-center text-text-secondary">
          {t("auth:extension.empty")}
        </Text>
      ) : (
        devices.map(({ id, created_at }) => {
          const date = formatter.formatInstant(created_at, {
            dateStyle: "medium",
            timeStyle: "medium",
          });
          return (
            <View key={id} className="flex-row items-center gap-3">
              <Text className="flex-1 text-text-primary">
                {t("auth:extension.connectedAt", { date })}
              </Text>
              <SettingsActionButton
                accessibilityLabel={t("auth:extension.revokeLabel", { date })}
                icon={<Unlink size={20} color={colors.status.error} />}
                loading={busy === id}
                disabled={busy !== null}
                variant="dangerText"
                onPress={() => revoke(id, date)}
              />
            </View>
          );
        })
      )}
    </>
  );
}

function isInvalidPairing(error: unknown) {
  // Invalid and expired grants both return 400. A missing endpoint on an
  // older self-hosted server isn't a reason to reject the user's code.
  return error instanceof ApiError && error.status === 400;
}

function ConnectExtension({
  account,
  manual,
  onManual,
  onDone,
}: {
  account: ExtensionAccount;
  manual: boolean;
  onManual: () => void;
  onDone: (claimDeadline: number) => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const themed = useThemedStyles(themedStyles);
  const { busy, run } = useExtensionAction(account);
  const [code, setCode] = useState("");
  const [invalidCode, setInvalidCode] = useState(false);
  const [scanning, setScanning] = useState(false);
  const closeScanner = useCallback(() => setScanning(false), []);
  const [review, setReview] = useState<{
    token: string;
    expiresAt: number;
    code: string;
  } | null>(null);

  const expire = useCallback(() => {
    setReview(null);
    if (manual) {
      setInvalidCode(true);
      return;
    }
    showNativeNotice({
      message: message("auth:extension.invalid"),
      tone: "warning",
    });
  }, [manual]);

  useEffect(() => {
    if (!review || busy) return;
    const timer = setTimeout(() => {
      if (account.current()) expire();
    }, review.expiresAt - Date.now());
    return () => clearTimeout(timer);
  }, [review, busy, account, expire]);

  function inspect(raw: string) {
    if (invalidCode || !/^[A-Z]{8}$/.test(raw)) return;
    Keyboard.dismiss();
    void run("inspect", "errors:generic.message", async (current) => {
      const started = Date.now();
      let result;
      try {
        result = await extensionPairing.inspect(raw);
      } catch (error) {
        if (!current()) return;
        if (isInvalidPairing(error)) return expire();
        throw error;
      }
      if (!current()) return;
      const expiresAt = started + result.expires_in * 1000;
      if (
        !result.approval_token ||
        !Number.isFinite(expiresAt) ||
        expiresAt <= Date.now()
      ) {
        expire();
        return;
      }
      setReview({ token: result.approval_token, expiresAt, code: raw });
    });
  }

  if (review) {
    const decide = (decision: "approve" | "reject") =>
      run(decision, "auth:extension.failed", async (current) => {
        if (Date.now() >= review.expiresAt) return expire();
        try {
          await extensionPairing[decision](review.token);
        } catch (error) {
          if (!current()) return;
          if (isInvalidPairing(error)) return expire();
          throw error;
        }
        if (!current()) return;
        if (decision === "reject") {
          showNativeNotice({
            message: message("auth:extension.rejected"),
            tone: "info",
          });
        }
        onDone(decision === "approve" ? review.expiresAt : 0);
      });
    return (
      <>
        <ExtensionHeading>{t("auth:extension.checkCode")}</ExtensionHeading>
        <View className="gap-3">
          <View className="rounded-xl bg-surface-subtle px-3 py-5">
            <Text
              accessibilityLabel={review.code.split("").join(" ")}
              numberOfLines={1}
              adjustsFontSizeToFit
              style={styles.identity}
              className="text-center font-mono text-4xl font-bold tracking-wider text-text-primary"
            >
              {displayPairingCode(review.code)}
            </Text>
          </View>
          <Text
            style={styles.identity}
            className="text-center text-sm text-text-secondary"
          >
            {account.email}
          </Text>
        </View>
        <Text className="text-base leading-6 text-text-secondary">
          {t("auth:extension.consent")}
        </Text>
        <SettingsActionButton
          variant="primary"
          label={t("auth:extension.approve")}
          loading={busy === "approve"}
          disabled={busy !== null}
          onPress={() => void decide("approve")}
        />
        <SettingsActionButton
          label={t("auth:extension.reject")}
          loading={busy === "reject"}
          disabled={busy !== null}
          onPress={() => void decide("reject")}
        />
      </>
    );
  }

  const heading = (
    <ExtensionHeading>{t("auth:extension.connect")}</ExtensionHeading>
  );
  if (scanning) {
    return (
      <>
        {heading}
        <PairingScanner
          onClose={closeScanner}
          onResult={(data) => {
            if (!account.current()) return;
            closeScanner();
            if (data === null) {
              showNativeNotice({
                message: message("auth:extension.cameraFailed"),
                tone: "warning",
              });
              return;
            }
            const qr = readPairingQr(data, account.origin);
            if ("error" in qr) {
              showNativeNotice({
                message: message(qr.error),
                tone: "warning",
              });
              return;
            }
            inspect(qr.code);
          }}
        />
      </>
    );
  }

  function startScan() {
    void run(
      "camera",
      "auth:extension.cameraFailed",
      async (current, signal) => {
        Keyboard.dismiss();
        const permission = await Camera.requestCameraPermissionsAsync();
        if (!current()) return;
        if (permission.granted) {
          setScanning(true);
          return;
        }
        const openSettings = await confirmNativeDialog({
          title: message("auth:extension.scan"),
          message: message("auth:extension.cameraDenied"),
          confirmLabel: message("common:actions.openSettings"),
          cancelLabel: message("auth:extension.manual"),
          signal,
        });
        if (!current()) return;
        if (openSettings) await Linking.openSettings();
        else onManual();
      },
    );
  }

  if (!manual) {
    return (
      <>
        {heading}
        <View className="gap-3">
          <SettingsActionButton
            icon={<ScanQrCode size={20} color={colors.action.secondaryFg} />}
            label={t("auth:extension.scan")}
            loading={busy === "camera" || busy === "inspect"}
            disabled={busy !== null}
            onPress={startScan}
          />
          <AuthMethodDivider />
          <SettingsActionButton
            icon={<KeyboardIcon size={20} color={colors.action.secondaryFg} />}
            label={t("auth:extension.manual")}
            disabled={busy !== null}
            onPress={onManual}
          />
        </View>
      </>
    );
  }

  return (
    <>
      {heading}
      <View className="gap-2">
        <Text className="text-text-primary font-medium">
          {t("auth:extension.code")}
        </Text>
        <TextInput
          accessibilityLabel={t("auth:extension.code")}
          accessibilityHint={
            invalidCode ? t("auth:extension.invalid") : undefined
          }
          autoFocus
          selectTextOnFocus
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect={false}
          spellCheck={false}
          editable={!busy}
          placeholder={displayPairingCode("XXXXXXXX")}
          placeholderTextColor={colors.text.muted}
          style={[themed.code, invalidCode && themed.invalidInput]}
          value={displayPairingCode(code)}
          onChangeText={(input) => {
            const letters = input.trim().replace("-", "");
            if (!/^[a-zA-Z]{0,8}$/.test(letters)) return;
            const next = letters.toUpperCase();
            if (next !== code) setInvalidCode(false);
            setCode(next);
          }}
          onSubmitEditing={() => inspect(code)}
        />
        {invalidCode ? (
          <Text
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={themed.fieldError}
          >
            {t("auth:extension.invalid")}
          </Text>
        ) : null}
      </View>
      <SettingsActionButton
        label={t("common:actions.continue")}
        variant="primary"
        disabled={invalidCode || code.length !== 8 || busy !== null}
        loading={busy === "inspect"}
        onPress={() => inspect(code)}
      />
    </>
  );
}

function PairingScanner({
  onResult,
  onClose,
}: {
  onResult: (data: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const live = useRef(false);
  // A system permission prompt can resolve before the app regains focus.
  const [ready, setReady] = useState(AppState.currentState === "active");
  useLayoutEffect(() => {
    live.current = true;
    const listener = AppState.addEventListener("change", (state) => {
      if (!live.current) return;
      if (state === "active") setReady(true);
      else {
        live.current = false;
        onClose();
      }
    });
    if (AppState.currentState === "active") setReady(true);
    return () => {
      live.current = false;
      listener.remove();
    };
  }, [onClose]);
  if (!ready) return <ActivityIndicator />;
  return (
    <>
      <CameraView
        accessibilityLabel={t("auth:extension.scan")}
        style={styles.preview}
        facing="back"
        mute
        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
        onBarcodeScanned={({ type, data }) => {
          if (
            !live.current ||
            AppState.currentState !== "active" ||
            type !== "qr"
          )
            return;
          live.current = false;
          onResult(data);
        }}
        onMountError={() => {
          if (!live.current) return;
          live.current = false;
          onResult(null);
        }}
      />
      <SettingsActionButton
        label={t("common:actions.cancel")}
        onPress={() => {
          live.current = false;
          onClose();
        }}
      />
    </>
  );
}

const styles = {
  identity: { writingDirection: "ltr" },
  preview: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 320,
    aspectRatio: 1,
  },
} as const;

const themedStyles = createThemedStyles(({ colors }) => ({
  invalidInput: { borderColor: colors.status.error },
  fieldError: {
    color: colors.status.error,
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: 2,
  },
  code: {
    backgroundColor: colors.surface.subtle,
    borderColor: colors.border.input,
    borderWidth: 1,
    borderRadius: 8,
    color: colors.text.primary,
    writingDirection: "ltr",
    textAlign: "center",
    fontSize: 22,
    letterSpacing: 2,
    padding: 12,
  },
}));
