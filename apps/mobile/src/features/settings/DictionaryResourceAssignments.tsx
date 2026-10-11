import { useState } from "react";
import {
  I18nManager,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Check, ChevronRight } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { useDictionaryResourceAssignments } from "@lumoralingo/shared/local-dictionaries/view-model";
import type {
  DictionaryResourceAssignment,
  LocalDictionaryPort,
} from "@lumoralingo/shared/local-dictionaries";
import { useMobileTheme } from "../../theme/mobileThemeContext";

export function DictionaryResourceAssignments({
  port,
  installationId,
}: {
  port: LocalDictionaryPort;
  installationId: string;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={[styles.section, { borderColor: colors.border.subtle }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={styles.button}
      >
        <Text style={{ color: colors.text.primary }}>
          {t("dictionary:linked.resources.title")}
        </Text>
      </Pressable>
      {open && (
        <ResourceEditor
          key={installationId}
          port={port}
          installationId={installationId}
        />
      )}
    </View>
  );
}
function ResourceEditor({
  port,
  installationId,
}: {
  port: LocalDictionaryPort;
  installationId: string;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const model = useDictionaryResourceAssignments(port, installationId);
  const directory = model.location.directory;
  const inherited = (entry: DictionaryResourceAssignment) =>
    !model.selected(entry) &&
    model.draft.some(
      (a) =>
        a.kind === "directory" &&
        (a.path === "" || entry.path.startsWith(a.path + "/")),
    );
  const button = (
    label: string,
    onPress: () => void,
    disabled = model.busy,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, { opacity: disabled ? 0.5 : 1 }]}
    >
      <Text style={{ color: colors.text.primary }}>{label}</Text>
    </Pressable>
  );
  const choice = (entry: DictionaryResourceAssignment, label: string) => (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{
        checked: model.selected(entry) || inherited(entry),
        disabled: model.busy || inherited(entry),
      }}
      disabled={model.busy || inherited(entry)}
      onPress={() => model.toggle(entry)}
      style={styles.choice}
    >
      <View style={[styles.checkbox, { borderColor: colors.text.primary }]}>
        {(model.selected(entry) || inherited(entry)) && (
          <Check size={14} color={colors.text.primary} />
        )}
      </View>
      <Text style={[styles.name, { color: colors.text.primary }]}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={styles.content}>
      <Text style={[styles.caption, { color: colors.text.secondary }]}>
        {t("dictionary:linked.resources.hint")}
      </Text>
      <View style={styles.selected}>
        {model.draft.map((entry) => (
          <Pressable
            key={entry.kind + ":" + entry.path}
            accessibilityRole="button"
            accessibilityLabel={t("dictionary:linked.resources.unassign", {
              name: entry.path || "/",
            })}
            disabled={model.busy}
            onPress={() => model.toggle(entry)}
            style={[styles.chip, { borderColor: colors.border.subtle }]}
          >
            <Text style={[styles.caption, { color: colors.text.primary }]}>
              {entry.path || t("dictionary:linked.resources.folderScope")}
              {entry.kind === "directory" && entry.path ? "/" : ""} ×
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.row}>
        {!!directory &&
          button(t("common:actions.back"), () =>
            model.browse(
              directory.includes("/")
                ? directory.slice(0, directory.lastIndexOf("/"))
                : "",
            ),
          )}
        <Text
          style={[styles.name, styles.caption, { color: colors.text.muted }]}
        >
          {directory || "/"}
        </Text>
      </View>
      <View style={styles.row}>
        {choice(
          { kind: "directory", path: directory },
          t("dictionary:linked.resources.folderScope"),
        )}
      </View>
      <ScrollView
        nestedScrollEnabled
        style={[styles.files, { borderColor: colors.border.subtle }]}
        contentContainerStyle={styles.content}
      >
        {model.data?.entries.map((entry) => (
          <View key={entry.kind + ":" + entry.path} style={styles.row}>
            {choice(
              entry,
              entry.path.slice(directory ? directory.length + 1 : 0) +
                (entry.kind === "directory" ? "/" : ""),
            )}
            {entry.kind === "directory" && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("dictionary:linked.resources.browse", {
                  name: entry.path,
                })}
                disabled={model.busy}
                onPress={() => model.browse(entry.path)}
                style={styles.button}
              >
                <ChevronRight
                  size={18}
                  color={colors.text.primary}
                  style={{
                    transform: [{ scaleX: I18nManager.isRTL ? -1 : 1 }],
                  }}
                />
              </Pressable>
            )}
          </View>
        ))}
      </ScrollView>
      <View style={styles.selected}>
        {model.location.offset > 0 &&
          button(t("dictionary:linked.resources.previous"), () =>
            model.browse(directory, Math.max(0, model.location.offset - 128)),
          )}
        {model.data?.nextOffset !== undefined &&
          button(t("dictionary:linked.resources.next"), () =>
            model.browse(directory, model.data!.nextOffset),
          )}
        {button(
          t("common:actions.save"),
          () => void model.save(),
          model.busy || !model.data || !!model.error,
        )}
      </View>
      {model.selectionLimited && (
        <Text
          accessibilityRole="alert"
          style={[styles.caption, { color: colors.status.error }]}
        >
          {t("dictionary:linked.resources.limit")}
        </Text>
      )}
      {!!model.error && (
        <Text
          accessibilityRole="alert"
          style={[styles.caption, { color: colors.status.error }]}
        >
          {t(
            model.error === "source-changed"
              ? "dictionary:linked.changed"
              : "dictionary:linked.error",
          )}
        </Text>
      )}
      {model.saved && (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.caption, { color: colors.text.secondary }]}
        >
          {t("dictionary:linked.resources.saved")}
        </Text>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  section: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 8 },
  content: { gap: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  selected: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  button: { paddingHorizontal: 8, paddingVertical: 12 },
  choice: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
    gap: 8,
    paddingVertical: 10,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderWidth: 1,
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  name: { flex: 1, fontSize: 13 },
  caption: { fontSize: 12, lineHeight: 18 },
  chip: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, padding: 6 },
  files: {
    maxHeight: 256,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 8,
    borderRadius: 6,
  },
});
