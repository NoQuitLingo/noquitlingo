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
  labCheckTools,
  useLabEpisodes,
  type LabWorkbench,
  type Name,
} from "@lumoralingo/shared/assistant";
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
  const e = useLabEpisodes(),
    { colors, nativeWindFallbacks } = useMobileTheme();
  return (
    <View className="gap-3">
      <Text className="text-sm text-text-secondary">
        Only episodes with a timed transcript and a secure audio link are
        listed. Opening one won’t start playback.
      </Text>
      <Choice
        label="Browse episodes from"
        value={e.source}
        options={e.sources}
        onChange={e.selectSource}
        busy={w.busy}
      />
      {e.showsFailed && (
        <Text className="text-sm text-text-secondary">
          Your followed shows couldn’t be loaded.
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
          accessibilityLabel={`Open ${ep.title}`}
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
            label="Previous page"
            onPress={e.back}
          />
        )}
        {e.more && (
          <SettingsActionButton
            size="sm"
            disabled={w.busy}
            label="More episodes"
            onPress={e.next}
          />
        )}
        <SettingsActionButton
          size="sm"
          variant="ghost"
          disabled={w.busy}
          label={e.failed || e.showsFailed ? "Retry" : "Refresh list"}
          onPress={e.refresh}
        />
      </View>
    </View>
  );
}
export function LabLessonChooser({ w }: { w: LabWorkbench }) {
  return (
    <Panel
      kind="lesson"
      title={
        w.view.lesson ? "Change podcast episode" : "Browse podcast episodes"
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
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(benchStyles);
  return (
    <Panel
      kind="check"
      title="Try a tool without connecting"
      open={w.checks}
      onToggle={w.toggleChecks}
    >
      {w.lobby && (
        <Text className="text-sm text-text-secondary">
          No lesson is open. Start with device details, screen context,
          highlights, or study time. Open a result after a search or report
          returns one.
        </Text>
      )}
      <Choice
        label={`Tool to try (${labCheckTools.length})`}
        value={w.name}
        options={labCheckTools}
        onChange={(s) => w.selectTool(s as Name)}
        busy={w.busy}
      />
      <View
        style={nativeWindFallbacks.borderDefault}
        className="gap-3 rounded-lg border border-border-default p-3"
      >
        <Text className="text-sm text-text-secondary">
          {w.description}
          {w.name === "save_word" && " This saves to your account."}
        </Text>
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
            label="Browse episodes for this tool"
            onPress={() => w.toggleChooser("check")}
          />
        )}
        {w.check.next === "back" && (
          <SettingsActionButton
            label="Return to podcast lesson"
            onPress={w.back}
          />
        )}
        {w.check.next === "find_highlight" && (
          <SettingsActionButton
            label="Try finding a highlight"
            onPress={() => w.selectTool("find_highlight")}
          />
        )}
        {w.chooser === "check" && <Episodes w={w} />}
        {!w.enabled && (
          <View className="gap-2">
            <Text className="text-sm text-text-secondary">
              This tool is off in your selection.
            </Text>
            <SettingsActionButton label="Enable this tool" onPress={w.enable} />
          </View>
        )}
        <SettingsActionButton
          variant="primary"
          disabled={!w.canRun}
          label={w.busy ? "Working…" : w.runLabel}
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
            <Text className="font-semibold">Result: </Text>
            {w.result.text}
          </Text>
          {w.result.canOpen && (
            <SettingsActionButton
              label="Choose a result to open"
              onPress={() => w.selectTool("open_destination")}
            />
          )}
        </View>
      )}
    </Panel>
  );
}
