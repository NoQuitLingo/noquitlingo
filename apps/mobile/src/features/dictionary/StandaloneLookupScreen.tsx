import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect } from "expo-router";
import { Mic, Square, X } from "lucide-react-native";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  STANDALONE_LOOKUP_MAX_CHARACTERS,
  shouldLookupStandaloneDictionaries,
} from "@lumoralingo/shared";
import { useFocusedActivitySource } from "../../currentActivity/useFocusedActivitySource";
import { HeaderBackButton } from "../../components/ui/HeaderBackButton";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { StandaloneLookupResults } from "./StandaloneLookupResults";
import { useStandaloneLookup } from "./useStandaloneLookup";
import { useStandaloneLookupDictation } from "./useStandaloneLookupDictation";

export type ExternalLookupEntry = {
  id: string;
  read: () => Promise<string | null>;
  isCurrent?: () => boolean;
};
type Props = { onClose: () => void; externalEntry?: ExternalLookupEntry };

export function StandaloneLookupScreen({ onClose, externalEntry }: Props) {
  const { t, formatter } = useI18n();
  const { colors, surfaces } = useMobileTheme();
  const styles = useThemedStyles(themedStyles);
  const { state, session } = useStandaloneLookup(externalEntry?.isCurrent);
  const [draft, setDraft] = useState("");
  const [entryReady, setEntryReady] = useState(!externalEntry);
  const [entryUnavailable, setEntryUnavailable] = useState(false);
  const incomingEpoch = useRef<number | undefined>(undefined);
  const stoppedDictationEpoch = useRef<number | null>(null);
  const completeDictation = useCallback(
    (text: string) => {
      const epoch = stoppedDictationEpoch.current;
      // Consume the Stop intent before submitting: duplicate native terminals
      // and late callbacks after Close/reset must never search again.
      stoppedDictationEpoch.current = null;
      if (
        epoch === null ||
        epoch !== session.getSnapshot().epoch ||
        !entryReady ||
        !text.trim()
      )
        return;
      Keyboard.dismiss();
      setEntryUnavailable(false);
      session.submit(text);
    },
    [entryReady, session],
  );
  const dictation = useStandaloneLookupDictation({
    disabled: !entryReady,
    maxChars: STANDALONE_LOOKUP_MAX_CHARACTERS,
    onChange: setDraft,
    onComplete: completeDictation,
    sessionKey: `standalone:${externalEntry?.id ?? "search"}:${state.epoch}`,
    value: draft,
  });
  useEffect(() => {
    if (!dictation.error) return;
    stoppedDictationEpoch.current = null;
    showNativeNotice({
      message: dictation.error,
      tone: "warning",
      dedupeKey: "standalone:dictation-error",
    });
  }, [dictation.error]);
  const close = useCallback(() => {
    stoppedDictationEpoch.current = null;
    // Dispatch navigation first. Retiring a stream must not gate leaving.
    onClose();
    Keyboard.dismiss();
    session.reset();
  }, [onClose, session]);
  useFocusEffect(
    useCallback(
      () => () => {
        stoppedDictationEpoch.current = null;
        session.reset();
      },
      [session],
    ),
  );
  useFocusEffect(
    useCallback(() => {
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        close();
        return true;
      });
      return () => back.remove();
    }, [close]),
  );
  useEffect(() => {
    const snapshot = session.getSnapshot();
    if (!snapshot.text && !snapshot.validation) {
      setDraft("");
      if (incomingEpoch.current !== snapshot.epoch) setEntryReady(true);
    }
  }, [session, state.epoch, state.text, state.validation]);
  useEffect(() => {
    if (!externalEntry) {
      setEntryReady(true);
      return;
    }
    let current = true;
    const epoch = session.getSnapshot().epoch;
    incomingEpoch.current = epoch;
    const valid = () => current && session.getSnapshot().epoch === epoch;
    Keyboard.dismiss();
    setEntryReady(false);
    setEntryUnavailable(false);
    // Defer consumption until the live effect owns the route. Development
    // effect replay cannot consume a payload twice or submit after retirement.
    void Promise.resolve()
      .then(async () => {
        if (!valid()) return;
        const text = await externalEntry.read();
        if (!valid()) return;
        incomingEpoch.current = undefined;
        setEntryReady(true);
        if (
          text === null ||
          (externalEntry.isCurrent && !externalEntry.isCurrent())
        ) {
          setEntryUnavailable(true);
          return;
        }
        setDraft(text);
        session.submit(text);
      })
      .catch(() => {
        if (valid()) {
          incomingEpoch.current = undefined;
          setEntryReady(true);
          setEntryUnavailable(true);
        }
      });
    return () => {
      current = false;
    };
  }, [externalEntry, session]);
  const submit = () => {
    if (!entryReady || dictation.isActive) return;
    Keyboard.dismiss();
    setEntryUnavailable(false);
    session.submit(draft);
  };
  const lookupTerm = useCallback(
    (word: string) => {
      Keyboard.dismiss();
      setDraft(word);
      session.submit(word);
    },
    [session],
  );
  const hasDictionaryQuery = shouldLookupStandaloneDictionaries(state.text);
  const term = hasDictionaryQuery ? state.text : undefined;
  useFocusedActivitySource("mobile:dictionary", {
    contribution: {
      id: "mobile:dictionary",
      platform: "mobile",
      domain: "lookup",
      activity: term ? "looking_up" : "browsing_dictionary",
      title: t("dictionary:lookup.title"),
      priority: 40,
      updatedAt: new Date().toISOString(),
      resource: { type: "dictionary", id: "dictionary" },
      state: { type: "generic", kind: "dictionary", data: { term } },
    },
    role: "primary",
    attention: "focused",
    signature: term ?? "dictionary",
  });
  const dictionary = state.dictionary;
  const dictionaryResolvedEmpty = Boolean(
    dictionary.data &&
    !dictionary.pending &&
    !dictionary.data.refreshFailed &&
    dictionary.data.dictionaryState !== "unavailable" &&
    dictionary.data.sources.every(
      (source) =>
        !source.found &&
        source.status !== "pending" &&
        source.status !== "error" &&
        source.status !== "unavailable",
    ),
  );
  const showDictionary =
    hasDictionaryQuery &&
    !(state.mode === "explain" && dictionaryResolvedEmpty);
  const fallbackKey =
    state.requestedMode === "explain" &&
    state.mode === "dictionary" &&
    !state.explanationError
      ? state.access === "guest"
        ? hasDictionaryQuery
          ? "dictionary:lookup.localFallback"
          : "dictionary:lookup.signInForExplanationNotice"
        : state.access === "offline"
          ? hasDictionaryQuery
            ? "dictionary:lookup.offlineFallback"
            : "errors:connection.message"
          : !hasDictionaryQuery
            ? "settings:aiConsent.permissionRequired"
            : null
      : null;
  const validationNotice = useRef<number | undefined>(undefined);
  const fallbackNotice = useRef<string | null>(null);
  const entryNotice = useRef<number | undefined>(undefined);
  // These notices belong to explicit lookups, not background cache refreshes.
  useEffect(() => {
    if (!state.validation || validationNotice.current === state.epoch) return;
    validationNotice.current = state.epoch;
    showNativeNotice({
      message:
        state.validation === "too-long"
          ? message("dictionary:lookup.tooLong", {
              limit: formatter.formatNumber(STANDALONE_LOOKUP_MAX_CHARACTERS),
            })
          : message("dictionary:lookup.empty"),
      tone: "warning",
      dedupeKey: `standalone:validation:${state.epoch}`,
    });
  }, [formatter, state.epoch, state.validation]);
  useEffect(() => {
    if (!fallbackKey) return;
    const key = `standalone:fallback:${state.epoch}:${fallbackKey}`;
    if (fallbackNotice.current === key) return;
    fallbackNotice.current = key;
    showNativeNotice({
      message: message(fallbackKey),
      tone: "warning",
      dedupeKey: key,
    });
  }, [fallbackKey, state.epoch]);
  useEffect(() => {
    if (!entryUnavailable || entryNotice.current === state.epoch) return;
    entryNotice.current = state.epoch;
    showNativeNotice({
      message: message("dictionary:lookup.selectionUnavailableNotice"),
      tone: "warning",
      dedupeKey: `standalone:entry:${state.epoch}`,
    });
  }, [entryUnavailable, state.epoch]);
  return (
    <KeyboardAvoidingView
      style={[styles.root, surfaces.page]}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      {/* Measure keyboard overlap from the full screen, not inside its safe
          area. Android edge-to-edge windows may not resize their content. */}
      <SafeAreaView
        style={styles.root}
        testID="dictionary-screen"
        collapsable={false}
      >
        <View style={styles.header}>
          <View style={styles.searchRow}>
            <HeaderBackButton
              accessibilityLabel={t("common:actions.back")}
              onPress={close}
              testID="dictionary-close"
            />
            <View style={styles.inputRow}>
              <TextInput
                className="font-sans"
                style={styles.input}
                testID="dictionary-search-input"
                accessibilityLabel={t("dictionary:lookup.placeholder")}
                placeholder={t("dictionary:lookup.placeholder")}
                placeholderTextColor={colors.text.muted}
                underlineColorAndroid="transparent"
                value={draft}
                onChangeText={setDraft}
                onSubmitEditing={() => submit()}
                returnKeyType="search"
                submitBehavior="submit"
                autoFocus={!externalEntry}
                editable={entryReady && !dictation.isActive}
                autoCapitalize="none"
                autoCorrect={false}
                multiline
                scrollEnabled
                textAlignVertical="center"
              />
              {draft.length > 0 && (
                <StyledPressable
                  accessibilityRole="button"
                  accessibilityLabel={t("dictionary:result.clearSearch")}
                  style={styles.clear}
                  hitSlop={4}
                  disabled={dictation.isActive}
                  accessibilityState={{ disabled: dictation.isActive }}
                  onPress={() => {
                    setDraft("");
                    setEntryUnavailable(false);
                    session.reset();
                  }}
                >
                  <X color={colors.text.muted} size={18} />
                </StyledPressable>
              )}
              {Platform.OS === "ios" &&
              dictation.available &&
              (dictation.isActive || !draft.trim()) ? (
                <StyledPressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    dictation.phase === "listening"
                      ? t("dictionary:conversation.stopVoice")
                      : dictation.phase === "connecting"
                        ? t("dictionary:conversation.cancelVoice")
                        : dictation.phase === "finalizing"
                          ? t("dictionary:conversation.finishingVoice")
                          : t("dictionary:conversation.startVoice")
                  }
                  accessibilityState={{
                    disabled:
                      dictation.phase === "finalizing" ||
                      (!dictation.canStart && !dictation.isActive),
                    selected: dictation.isActive,
                  }}
                  testID="dictionary-search-dictation"
                  hitSlop={4}
                  disabled={
                    dictation.phase === "finalizing" ||
                    (!dictation.canStart && !dictation.isActive)
                  }
                  onPress={() => {
                    if (dictation.isActive) {
                      stoppedDictationEpoch.current =
                        dictation.phase === "listening"
                          ? session.getSnapshot().epoch
                          : null;
                      void dictation.stop();
                    } else {
                      stoppedDictationEpoch.current = null;
                      Keyboard.dismiss();
                      void dictation.start();
                    }
                  }}
                  style={({ pressed }) => [
                    styles.dictation,
                    pressed && styles.dictationPressed,
                    !dictation.canStart &&
                      !dictation.isActive &&
                      styles.disabled,
                  ]}
                >
                  {dictation.phase === "connecting" ||
                  dictation.phase === "finalizing" ? (
                    <ActivityIndicator size="small" color={colors.text.muted} />
                  ) : dictation.phase === "listening" ? (
                    <Square
                      size={16}
                      fill={colors.status.errorFg}
                      color={colors.status.errorFg}
                    />
                  ) : (
                    <Mic size={18} color={colors.text.primary} />
                  )}
                </StyledPressable>
              ) : null}
            </View>
          </View>
        </View>
        {!entryReady ? (
          <View style={styles.empty}>
            <ActivityIndicator color={colors.text.primary} />
          </View>
        ) : !state.text ? (
          <View style={styles.empty} />
        ) : (
          <StandaloneLookupResults
            key={state.epoch}
            state={state}
            showDictionary={showDictionary}
            onRequestDetail={session.explainMore}
            onRetryExplanation={session.retryExplanation}
            onLookup={lookupTerm}
            onRetryDictionary={session.retryDictionary}
            onRetire={session.reset}
            queryLabel={
              draft.trim().replace(/\s+/gu, " ") !== state.text
                ? state.text
                : undefined
            }
          />
        )}
      </SafeAreaView>
    </KeyboardAvoidingView>
  );
}

const themedStyles = createThemedStyles(({ colors }) => ({
  root: { flex: 1, minHeight: 0 },
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 8 },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginStart: -8,
  },
  inputRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: colors.border.input,
    borderCurve: "continuous",
    borderRadius: 22,
    backgroundColor: colors.surface.muted,
    paddingHorizontal: 4,
    paddingStart: 14,
  },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 116,
    paddingVertical: 8,
    color: colors.text.primary,
    fontSize: 16,
    lineHeight: 24,
    writingDirection: "auto",
  },
  clear: {
    width: 36,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  dictation: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.action.ghostBg,
  },
  dictationPressed: { backgroundColor: colors.action.ghostBgHover },
  disabled: { opacity: 0.45 },
  empty: {
    flex: 1,
    padding: 28,
    justifyContent: "center",
    alignItems: "center",
  },
}));
