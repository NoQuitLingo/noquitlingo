import React, { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";
import {
  Gesture,
  GestureDetector,
  type PanGesture,
} from "react-native-gesture-handler";
import { scheduleOnRN } from "react-native-worklets";
import { message } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useHelpDisclosure } from "@noquitlingo/shared";
import type {
  DictionaryHtmlBody,
  LocalDictionaryErrorCode,
} from "@noquitlingo/shared/local-dictionaries";
import { dictionaryRequestId } from "@noquitlingo/shared/local-dictionaries/reader";
import { useDeviceDictionaryEntries } from "@noquitlingo/shared/local-dictionaries/entries-view-model";
import { localDictionaryPort } from "../../modules/local-dictionaries";
import { getLocalDictionaryView } from "../../modules/local-dictionaries/src/LocalDictionaryView";
import { useMobileTheme } from "../theme/mobileThemeContext";
import { dismissNativeNotice, showNativeNotice } from "./ui/nativeNotice";

type Props = {
  installationId: string;
  revision: string;
  body: DictionaryHtmlBody;
  query: string;
  onClose: () => void;
  scrollOffsets: Map<string, number>;
  onScrollOffset?: (offset: number) => void;
  horizontalGesture?: PanGesture;
  onInteractionStart?: () => void;
  onBeforeExpose?: (eventId: string) => Promise<boolean>;
  disclosureIdentity?: string;
};
export function DeviceDictionaryBody(props: Props) {
  const { installationId, revision, body, query } = props;
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const [retry, setRetry] = useState(0);
  const entries = useDeviceDictionaryEntries({
    port: localDictionaryPort,
    installationId,
    revision,
    body,
    query,
  });
  return (
    <View
      style={[styles.body, { backgroundColor: colors.surface.canvas }]}
      testID="device-dictionary-body"
    >
      {entries.data.body.total > 1 && (
        <View
          style={styles.controls}
          accessibilityLabel={t("dictionary:linked.entries")}
        >
          {entries.data.offset > 0 && (
            <Pressable
              accessibilityRole="button"
              disabled={entries.data.pending}
              onPress={entries.actions.previous}
              style={styles.button}
            >
              <Text style={{ color: colors.text.primary }}>
                {t("dictionary:linked.previous")}
              </Text>
            </Pressable>
          )}
          {entries.data.body.documents.map((doc, index) => (
            <Pressable
              key={doc.documentId}
              accessibilityRole="button"
              accessibilityState={{
                selected: index === entries.data.selected,
                disabled: entries.data.pending,
              }}
              disabled={entries.data.pending}
              onPress={() => entries.actions.select(index)}
              style={[
                styles.button,
                {
                  borderColor: colors.border.default,
                  borderWidth: index === entries.data.selected ? 2 : 1,
                },
              ]}
            >
              <Text style={{ color: colors.text.primary }}>
                {formatter.formatNumber(entries.data.offset + index + 1)}
              </Text>
            </Pressable>
          ))}
          {entries.data.body.nextOffset !== undefined && (
            <Pressable
              accessibilityRole="button"
              disabled={entries.data.pending}
              onPress={entries.actions.next}
              style={styles.button}
            >
              <Text style={{ color: colors.text.primary }}>
                {t("dictionary:linked.next")}
              </Text>
            </Pressable>
          )}
          <Text style={{ color: colors.text.muted }}>
            {t("dictionary:linked.entryCount", {
              countLabel: formatter.formatNumber(entries.data.body.total),
            })}
          </Text>
        </View>
      )}
      {entries.data.code && (
        <View style={styles.feedback}>
          <Text style={{ color: colors.text.secondary }}>
            {t("dictionary:cache.readFailed")}
          </Text>
          <Pressable
            onPress={entries.actions.retry}
            accessibilityRole="button"
            style={styles.button}
          >
            <Text style={{ color: colors.action.primaryBg }}>
              {t("common:actions.retry")}
            </Text>
          </Pressable>
        </View>
      )}
      {entries.data.document && (
        <NativeEntry
          key={`${installationId}:${revision}:${entries.data.document.documentId}:${retry}`}
          {...props}
          documentId={entries.data.document.documentId}
          followLink={entries.actions.followLink}
          onRetry={() => setRetry((value) => value + 1)}
        />
      )}
    </View>
  );
}

/** A page identity and native view lifetime, not a second presentation pipeline.
 * HTML and approved resources go directly from the native reader to WebView. */
function NativeEntry({
  installationId,
  revision,
  documentId,
  followLink,
  onClose,
  scrollOffsets,
  onScrollOffset,
  horizontalGesture,
  onInteractionStart,
  onRetry,
  onBeforeExpose,
  disclosureIdentity,
}: Props & {
  documentId: string;
  followLink: (
    term: string,
  ) => Promise<LocalDictionaryErrorCode | "not-found" | undefined>;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  const { colors, colorScheme } = useMobileTheme();
  const [pageId] = useState(dictionaryRequestId);
  const [status, setStatus] = useState("loading");
  const [warning, setWarning] = useState(false);
  const linkNotice = useRef<number | undefined>(undefined);
  const key = `${installationId}:${revision}:${documentId}`;
  const disclosure = useHelpDisclosure({
    identity: JSON.stringify([
      disclosureIdentity,
      "dictionary",
      installationId,
      revision,
      documentId,
    ]),
    available: status === "ready",
    onExpose: onBeforeExpose,
  });
  const NativeView = getLocalDictionaryView();
  const page = useMemo(
    () =>
      JSON.stringify({
        pageId,
        installationId,
        revision,
        documentId,
        theme: {
          background: colors.surface.canvas,
          foreground: colors.text.primary,
          link: colors.action.primaryBg,
          border: colors.border.default,
          fontFamily: "Arial, sans-serif",
          fontSize: 16,
          lineHeight: 1.6,
          colorScheme,
        },
      }),
    [pageId, installationId, revision, documentId, colors, colorScheme],
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") onClose();
    });
    return () => subscription.remove();
  }, [onClose]);
  useEffect(
    () => () => {
      if (linkNotice.current !== undefined)
        dismissNativeNotice(linkNotice.current);
    },
    [],
  );
  const code = NativeView ? status : "unsupported";
  return (
    <View style={styles.viewer}>
      {warning && (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.feedback, { color: colors.text.secondary }]}
        >
          {t("dictionary:linked.displayWarning")}
        </Text>
      )}
      {code !== "loading" && code !== "ready" && (
        <View style={styles.feedback}>
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: colors.text.secondary }}
          >
            {t(
              code === "limit-exceeded"
                ? "dictionary:linked.limit"
                : code === "source-changed"
                  ? "dictionary:linked.changed"
                  : "dictionary:cache.readFailed",
            )}
          </Text>
          <Pressable
            onPress={onRetry}
            accessibilityRole="button"
            style={styles.button}
          >
            <Text style={{ color: colors.action.primaryBg }}>
              {t("common:actions.retry")}
            </Text>
          </Pressable>
        </View>
      )}
      {disclosure.failed && (
        <View style={styles.feedback}>
          <Text style={{ color: colors.text.secondary }}>
            {t("dictionary:cache.readFailed")}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => void disclosure.admit()}
            style={styles.button}
          >
            <Text style={{ color: colors.action.primaryBg }}>
              {t("common:actions.retry")}
            </Text>
          </Pressable>
        </View>
      )}
      <DictionaryTouchSurface
        horizontalGesture={horizontalGesture}
        onInteractionStart={onInteractionStart}
      >
        {NativeView && (
          <View
            style={[styles.viewer, !disclosure.allowed && { opacity: 0 }]}
            pointerEvents={disclosure.allowed ? "auto" : "none"}
            accessibilityElementsHidden={!disclosure.allowed}
            importantForAccessibility={
              disclosure.allowed ? "auto" : "no-hide-descendants"
            }
          >
            <NativeView
              style={styles.viewer}
              page={page}
              scrollOffset={scrollOffsets.get(key) ?? 0}
              onDictionaryEvent={(event) => {
                const raw = event.nativeEvent.message;
                if (typeof raw !== "string" || raw.length > 8192) return;
                try {
                  const value = JSON.parse(raw);
                  if (value.pageId !== pageId) return;
                  if (value.type === "ready") {
                    setStatus("ready");
                    onScrollOffset?.(scrollOffsets.get(key) ?? 0);
                  } else if (value.type === "retired") onClose();
                  else if (value.type === "asset-error") setWarning(true);
                  else if (value.type === "error")
                    setStatus(
                      typeof value.code === "string"
                        ? value.code
                        : "read-failed",
                    );
                  else if (
                    value.type === "entry" &&
                    typeof value.term === "string" &&
                    value.term.trim() &&
                    value.term.length <= 1024 &&
                    status === "ready" &&
                    disclosure.allowed &&
                    disclosure.isCurrent()
                  ) {
                    void followLink(value.term.trim()).then((failure) => {
                      if (!failure || !disclosure.isCurrent()) return;
                      if (linkNotice.current !== undefined)
                        dismissNativeNotice(linkNotice.current);
                      linkNotice.current = showNativeNotice({
                        message: message(
                          failure === "not-found"
                            ? "dictionary:lookup.noMatch"
                            : failure === "source-changed"
                              ? "dictionary:linked.changed"
                              : "dictionary:cache.readFailed",
                        ),
                        tone: failure === "not-found" ? "info" : "warning",
                      });
                    });
                  } else if (
                    value.type === "scroll" &&
                    typeof value.offset === "number" &&
                    Number.isFinite(value.offset) &&
                    value.offset >= 0 &&
                    value.offset <= 33554432
                  ) {
                    if (!scrollOffsets.has(key) && scrollOffsets.size >= 32)
                      scrollOffsets.delete(scrollOffsets.keys().next().value!);
                    scrollOffsets.set(key, value.offset);
                    onScrollOffset?.(value.offset);
                  }
                } catch {
                  /* Only native view events are accepted; no publisher bridge. */
                }
              }}
            />
          </View>
        )}
        {(code === "loading" ||
          (code === "ready" && !disclosure.allowed && !disclosure.failed)) && (
          <View
            style={[styles.loading, { backgroundColor: colors.surface.canvas }]}
          >
            <Text
              accessibilityLiveRegion="polite"
              style={{ color: colors.text.muted }}
            >
              {t("dictionary:status.preparing")}
            </Text>
          </View>
        )}
      </DictionaryTouchSurface>
    </View>
  );
}

function DictionaryTouchSurface({
  horizontalGesture,
  onInteractionStart,
  children,
}: {
  horizontalGesture?: PanGesture;
  onInteractionStart?: () => void;
  children: React.ReactNode;
}) {
  const nativeGesture = useMemo(() => {
    const gesture = Gesture.Native()
      .enabled(Boolean(horizontalGesture))
      .shouldActivateOnStart(true)
      .disallowInterruption(true)
      .onTouchesDown(() => {
        // Native ownership can cancel the ancestor React touch responder.
        // Still let a fresh touch cancel any deferred position restoration.
        if (onInteractionStart) scheduleOnRN(onInteractionStart);
      });
    if (horizontalGesture)
      gesture.simultaneousWithExternalGesture(horizontalGesture);
    return gesture;
  }, [horizontalGesture, onInteractionStart]);
  // Keep a real RN View: the native gesture hook dispatches through this
  // wrapper to the publisher WebView, rather than calling ExpoView.onTouchEvent.
  const content = (
    <View style={styles.viewer} collapsable={false}>
      {children}
    </View>
  );
  // Dispatch native touch events inside RNGH instead of letting a WebView's
  // ancestor-interception lock cancel the pager on DOWN. Only the publisher
  // viewport participates; entry buttons above it keep their JS responders.
  return horizontalGesture ? (
    <GestureDetector gesture={nativeGesture}>{content}</GestureDetector>
  ) : (
    content
  );
}
const styles = StyleSheet.create({
  body: { flex: 1, minHeight: 0 },
  viewer: { flex: 1, minHeight: 0 },
  loading: {
    position: "absolute",
    top: 0,
    bottom: 0,
    start: 0,
    end: 0,
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  controls: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    padding: 8,
  },
  button: { padding: 10, minHeight: 44, borderRadius: 6 },
  feedback: { padding: 10 },
});
