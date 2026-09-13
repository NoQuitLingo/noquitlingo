import React from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  useReadingProgressDecision,
  type ReadingProgressDecisionHandle,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

export function ReadingProgressConflictControls({
  conflict,
  onResolved,
}: {
  conflict: ReadingProgressDecisionHandle;
  onResolved: () => void | Promise<unknown>;
}) {
  const { data, actions } = useReadingProgressDecision(
    conflict,
    getMobileClientCache(),
    onResolved,
  );
  return (
    <ReadingProgressConflictView
      candidates={conflict.candidates}
      busy={data.busy}
      failed={data.failed}
      onChoose={(choice) => {
        void actions.choose(choice);
      }}
      onRefresh={() => {
        void onResolved();
      }}
    />
  );
}

export function ReadingProgressConflictView({
  candidates,
  busy,
  failed,
  onChoose,
  onRefresh,
}: {
  candidates: ReadonlyArray<{ index: number }>;
  busy: boolean;
  failed: boolean;
  onChoose: (choice: "remote" | number) => void;
  onRefresh: () => void;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const themed = useThemedStyles(styles);
  return (
    <View style={themed.panel} testID="reading-progress-conflict">
      <Text accessibilityRole="header" style={themed.title}>
        {t("reading:progressConflict.title")}
      </Text>
      <Text style={themed.message}>
        {t("reading:progressConflict.description")}
      </Text>
      {busy && (
        <View style={themed.busy}>
          <ActivityIndicator color={colors.text.primary} />
          <Text style={themed.message}>
            {t("reading:progressConflict.busy")}
          </Text>
        </View>
      )}
      {failed && (
        <Text accessibilityRole="alert" style={themed.message}>
          {t("reading:progressConflict.failed")}
        </Text>
      )}
      <ScrollView
        style={themed.choices}
        contentContainerStyle={themed.choiceContent}
      >
        {failed ? (
          <TouchableOpacity
            accessible
            accessibilityRole="button"
            accessibilityLabel={t("reading:progressConflict.refresh")}
            style={themed.button}
            onPress={onRefresh}
          >
            <Text style={themed.action}>
              {t("reading:progressConflict.refresh")}
            </Text>
          </TouchableOpacity>
        ) : (
          <>
            <TouchableOpacity
              accessible
              accessibilityRole="button"
              accessibilityLabel={t("reading:progressConflict.keepRemote")}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              style={themed.button}
              onPress={() => onChoose("remote")}
            >
              <Text style={themed.action}>
                {t("reading:progressConflict.keepRemote")}
              </Text>
            </TouchableOpacity>
            {candidates.map((candidate, index) => (
              <TouchableOpacity
                key={index}
                accessible
                accessibilityRole="button"
                accessibilityLabel={t("reading:progressConflict.useLocal", {
                  number: formatter.formatNumber(candidate.index + 1),
                })}
                accessibilityState={{ disabled: busy }}
                disabled={busy}
                style={themed.button}
                onPress={() => onChoose(index)}
              >
                <Text style={themed.action}>
                  {t("reading:progressConflict.useLocal", {
                    number: formatter.formatNumber(candidate.index + 1),
                  })}
                </Text>
              </TouchableOpacity>
            ))}
          </>
        )}
      </ScrollView>
    </View>
  );
}
const styles = createThemedStyles(({ colors }) => ({
  panel: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
    backgroundColor: colors.surface.card,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border.default,
  },
  title: { color: colors.text.primary, fontWeight: "600" },
  message: { color: colors.text.secondary, fontSize: 13, lineHeight: 19 },
  busy: { flexDirection: "row", gap: 8, alignItems: "center" },
  choices: { maxHeight: 180 },
  choiceContent: { gap: 8 },
  button: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.default,
    justifyContent: "center",
  },
  action: { color: colors.action.primaryBg, fontWeight: "600" },
}));
