import type { ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Headphones,
  Wrench,
} from "lucide-react-native";
import {
  useLabEpisodes,
  type LabWorkbench,
  type Name,
} from "@lumoralingo/shared/assistant";
import { useI18n } from "@lumoralingo/i18n/react";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import {
  ExpoSettingsPicker,
  SettingsActionButton,
} from "../../settings/ExpoSettingsControls";

function Panel({
  title,
  open,
  onToggle,
  kind,
  children,
}: {
  title: string;
  open: boolean;
  onToggle(): void;
  kind: "lesson" | "check";
  children: ReactNode;
}) {
  const { colors, nativeWindFallbacks } = useMobileTheme(),
    Icon = kind === "lesson" ? Headphones : Wrench,
    Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View
      style={nativeWindFallbacks.borderDefault}
      className="rounded-xl border border-border-default bg-surface-card"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: open }}
        testID={
          kind === "lesson"
            ? "assistant-choose-lesson"
            : "assistant-local-checks"
        }
        onPress={onToggle}
        className="min-h-12 flex-row items-center gap-3 px-4 py-2 active:opacity-70"
      >
        <Icon size={18} color={colors.text.secondary} accessible={false} />
        <Text className="flex-1 font-semibold text-text-primary">{title}</Text>
        <Chevron size={16} color={colors.text.secondary} accessible={false} />
      </Pressable>
      {open && (
        <View
          style={nativeWindFallbacks.borderTopSubtle}
          className="gap-3 border-t border-border-subtle p-3"
        >
          {children}
        </View>
      )}
    </View>
  );
}
function Choice({
  label,
  value,
  options,
  onChange,
  busy,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  busy: boolean;
}) {
  return (
    <View className="gap-1">
      <Text className="text-sm font-semibold text-text-primary">{label}</Text>
      <ExpoSettingsPicker
        accessibilityLabel={label}
        testID={`lab-choice-${label}`}
        enabled={!busy}
        value={value}
        options={options}
        onValueChange={onChange}
      />
    </View>
  );
}
function Episodes({ w }: { w: LabWorkbench }) {
  const { t } = useI18n();
  const e = useLabEpisodes(),
    { colors, nativeWindFallbacks } = useMobileTheme();
  return (
    <View className="gap-3">
      <Text className="text-sm text-text-secondary">
        {t("settings:liveAssistant.lab.requirements")}
      </Text>
      <Choice
        label={t("settings:liveAssistant.lab.browseFrom")}
        value={e.source}
        options={e.sources}
        onChange={e.selectSource}
        busy={w.busy}
      />
      {e.showsFailed && (
        <Text className="text-sm text-text-secondary">
          {t("settings:liveAssistant.lab.showsFailed")}
        </Text>
      )}
      {!!e.message && (
        <Text
          accessibilityLiveRegion="polite"
          className="text-sm text-text-secondary"
        >
          {e.message}
        </Text>
      )}
      {e.choices.map((ep) => (
        <Pressable
          key={ep.id}
          accessibilityRole="button"
          accessibilityLabel={t("sources:library.a11y.openItem", {
            title: ep.title,
          })}
          accessibilityHint={ep.subtitle}
          disabled={w.busy}
          onPress={() => void w.load(ep.id)}
          style={nativeWindFallbacks.borderBottomSubtle}
          className="min-h-12 flex-row items-center gap-3 border-b border-border-subtle px-2 py-2 active:bg-surface-subtle"
        >
          <View className="min-w-0 flex-1">
            <Text className="font-semibold text-text-primary">{ep.title}</Text>
            <Text className="text-xs text-text-secondary">{ep.subtitle}</Text>
          </View>
          <ChevronRight
            size={16}
            color={colors.text.secondary}
            accessible={false}
          />
        </Pressable>
      ))}
      <View className="flex-row flex-wrap gap-2">
        {e.previous && (
          <SettingsActionButton
            size="sm"
            disabled={w.busy}
            label={t("content:pdf.previousPage")}
            onPress={e.back}
          />
        )}
        {e.more && (
          <SettingsActionButton
            size="sm"
            disabled={w.busy}
            label={t("settings:liveAssistant.lab.more")}
            onPress={e.next}
          />
        )}
        <SettingsActionButton
          size="sm"
          variant="ghost"
          disabled={w.busy}
          label={
            e.failed || e.showsFailed
              ? t("common:actions.retry")
              : t("common:actions.refresh")
          }
          onPress={e.refresh}
        />
      </View>
    </View>
  );
}
export function LabLessonChooser({ w }: { w: LabWorkbench }) {
  const { t } = useI18n();
  return (
    <Panel
      kind="lesson"
      title={
        w.view.lesson
          ? t("settings:liveAssistant.lab.change")
          : t("settings:liveAssistant.lab.browse")
      }
      open={w.chooser === "lesson"}
      onToggle={() => w.toggleChooser("lesson")}
    >
      <Episodes w={w} />
    </Panel>
  );
}
const benchStyles = createThemedStyles(({ colors }) => ({
  input: { borderColor: colors.border.input },
}));

export function LabToolBench({ w }: { w: LabWorkbench }) {
  const { t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(benchStyles);
  return (
    <Panel
      kind="check"
      title={t("settings:liveAssistant.lab.tryTool")}
      open={w.checks}
      onToggle={w.toggleChecks}
    >
      {w.lobby && (
        <Text className="text-sm text-text-secondary">
          {t("settings:liveAssistant.lab.lobby")}
        </Text>
      )}
      <Choice
        label={w.toolLabel}
        value={w.name}
        options={w.checkTools}
        onChange={(s) => w.selectTool(s as Name)}
        busy={w.busy}
      />
      <View
        style={nativeWindFallbacks.borderDefault}
        className="gap-3 rounded-lg border border-border-default p-3"
      >
        <Text className="text-sm text-text-secondary">{w.description}</Text>
        {!!w.inputHint && (
          <Text className="text-sm text-text-primary">{w.inputHint}</Text>
        )}
        {w.check.fields.map((f) =>
          f.kind === "choice" ? (
            <Choice
              key={f.key}
              label={f.label}
              options={f.options}
              value={f.value}
              onChange={(s) => w.changeField(f.key, s)}
              busy={w.busy}
            />
          ) : (
            <View key={f.key} className="gap-1">
              <Text className="text-sm font-semibold text-text-primary">
                {f.label}
              </Text>
              <TextInput
                style={themedStyles.input}
                accessibilityLabel={f.label}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType={f.kind === "seconds" ? "decimal-pad" : "default"}
                maxLength={f.maxLength}
                placeholder={
                  f.placeholder ??
                  (f.kind === "date" ? "YYYY-MM-DD" : undefined)
                }
                placeholderTextColor={colors.text.muted}
                editable={!w.busy}
                value={f.value}
                onChangeText={(s) => w.changeField(f.key, s)}
                className="min-h-12 rounded-xl border border-border-input bg-surface-subtle px-3 text-text-primary"
              />
            </View>
          ),
        )}
        {!!w.check.reason && (
          <Text className="text-sm text-text-secondary">{w.check.reason}</Text>
        )}
        {w.check.next === "episodes" && (
          <SettingsActionButton
            label={t("settings:liveAssistant.lab.browseForTool")}
            onPress={() => w.toggleChooser("check")}
          />
        )}
        {w.check.next === "back" && (
          <SettingsActionButton
            label={t("settings:liveAssistant.lab.back")}
            onPress={w.back}
          />
        )}
        {w.check.next === "find_highlight" && (
          <SettingsActionButton
            label={t("settings:liveAssistant.lab.findHighlights")}
            onPress={() => w.selectTool("find_highlight")}
          />
        )}
        {w.chooser === "check" && <Episodes w={w} />}
        {!w.enabled && (
          <View className="gap-2">
            <Text className="text-sm text-text-secondary">
              {t("settings:liveAssistant.lab.off")}
            </Text>
            <SettingsActionButton
              label={t("settings:liveAssistant.lab.enable")}
              onPress={w.enable}
            />
          </View>
        )}
        <SettingsActionButton
          variant="primary"
          disabled={!w.canRun}
          label={w.busy ? t("settings:wordbooks.working") : w.runLabel}
          onPress={() => void w.run()}
        />
      </View>
      {w.result && (
        <View className="gap-2">
          <Text
            accessibilityLiveRegion="polite"
            selectable
            className="text-sm text-text-primary"
          >
            <Text className="font-semibold">
              {t("settings:liveAssistant.lab.result")}{" "}
            </Text>
            {w.result.text}
          </Text>
          {w.result.canOpen && (
            <SettingsActionButton
              label={t("settings:liveAssistant.lab.chooseToOpen")}
              onPress={() => w.selectTool("open_destination")}
            />
          )}
        </View>
      )}
    </Panel>
  );
}
