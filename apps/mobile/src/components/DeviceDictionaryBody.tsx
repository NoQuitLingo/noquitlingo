import React, { useMemo } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import type { LookupOrigin } from "@lumoralingo/shared";
import type { DictionaryHtmlBody } from "@lumoralingo/shared/local-dictionaries";
import { useDeviceDictionaryEntries } from "@lumoralingo/shared/local-dictionaries/entries-view-model";
import { useDictionaryPresentation } from "@lumoralingo/shared/local-dictionaries/presentation-view-model";
import { safeExternalLink } from "@lumoralingo/shared/local-dictionaries/presentation";
import { localDictionaryPort } from "../../modules/local-dictionaries";
import { getLocalDictionaryView } from "../../modules/local-dictionaries/src/LocalDictionaryView";
import { useMobileTheme } from "../theme/mobileThemeContext";
export function DeviceDictionaryBody({
  installationId,
  revision,
  body,
  query,
  onLookupTerm,
  onClose,
  scrollOffsets,
}: {
  installationId: string;
  revision: string;
  body: DictionaryHtmlBody;
  query: string;
  onLookupTerm?: (word: string, origin?: LookupOrigin) => void;
  onClose: () => void;
  scrollOffsets: Map<string, number>;
}) {
  const { t, formatter } = useI18n();
  const { colors, colorScheme } = useMobileTheme();
  const entries = useDeviceDictionaryEntries({
    port: localDictionaryPort,
    installationId,
    revision,
    body,
    query,
  });
  const theme = useMemo(
    () => ({
      background: colors.surface.canvas,
      foreground: colors.text.primary,
      link: colors.action.primaryBg,
      border: colors.border.default,
      fontFamily: "Arial, sans-serif",
      fontSize: 16,
      lineHeight: 1.6,
      colorScheme,
    }),
    [colors, colorScheme],
  );
  const key = `${installationId}:${revision}:${entries.data.document?.documentId}`;
  const model = useDictionaryPresentation({
    port: localDictionaryPort,
    installationId,
    revision,
    documentId: entries.data.document?.documentId,
    theme,
    onClose,
    onEntry: (word) =>
      onLookupTerm?.(word, {
        sourceTerm: query,
        relation: "dictionary-entry",
        dictionarySourceId: `device:${installationId}`,
      }),
    onScroll: (offset) => {
      if (!scrollOffsets.has(key) && scrollOffsets.size >= 32)
        scrollOffsets.delete(scrollOffsets.keys().next().value!);
      scrollOffsets.set(key, offset);
    },
  });
  const NativeView = getLocalDictionaryView();
  return (
    <View style={styles.body} testID="device-dictionary-body">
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
      {model.data.warnings.includes("assets-unavailable") && (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.feedback, { color: colors.text.secondary }]}
        >
          {t("dictionary:linked.displayWarning")}
        </Text>
      )}
      {model.data.externalLink && (
        <View accessibilityViewIsModal style={styles.feedback}>
          <Text style={{ color: colors.text.primary }}>
            {t("dictionary:linked.externalConfirm", {
              host: new URL(model.data.externalLink).hostname,
            })}
          </Text>
          <Pressable
            accessibilityRole="button"
            style={styles.button}
            onPress={() => {
              const url = model.data.externalLink;
              model.actions.dismissExternalLink();
              if (url && safeExternalLink(url) === url)
                void Linking.openURL(url).catch(model.actions.unavailable);
            }}
          >
            <Text style={{ color: colors.action.primaryBg }}>
              {t("dictionary:linked.openBrowser")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            style={styles.button}
            onPress={model.actions.dismissExternalLink}
          >
            <Text style={{ color: colors.text.primary }}>
              {t("common:actions.cancel")}
            </Text>
          </Pressable>
        </View>
      )}
      {model.data.code && (
        <View style={styles.feedback}>
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: colors.text.secondary }}
          >
            {t(
              model.data.code === "limit-exceeded"
                ? "dictionary:linked.limit"
                : model.data.code === "source-changed"
                  ? "dictionary:linked.changed"
                  : "dictionary:cache.readFailed",
            )}
          </Text>
          <Pressable
            onPress={model.actions.retry}
            accessibilityRole="button"
            style={styles.button}
          >
            <Text style={{ color: colors.action.primaryBg }}>
              {t("common:actions.retry")}
            </Text>
          </Pressable>
        </View>
      )}
      <View style={styles.viewer}>
        {model.data.url && model.data.session && NativeView && (
          <NativeView
            key={model.data.session.presentationId}
            style={styles.viewer}
            presentation={JSON.stringify({
              presentationId: model.data.session.presentationId,
              capability: model.data.session.capability,
            })}
            scrollOffset={scrollOffsets.get(key) ?? 0}
            onDictionaryEvent={(event) => {
              const message = event.nativeEvent.message;
              if (typeof message !== "string" || message.length > 8192) return;
              try {
                const value = JSON.parse(message);
                if (
                  value.type === "unavailable" &&
                  Object.keys(value).sort().join() === "code,type"
                )
                  model.actions.unavailable();
                else model.actions.event(value);
              } catch {
                /* controlled native events only */
              }
            }}
          />
        )}
        {model.data.pending && (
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
      </View>
    </View>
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
