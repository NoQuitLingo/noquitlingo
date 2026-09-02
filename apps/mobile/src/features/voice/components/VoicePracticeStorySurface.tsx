import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  Beaker,
  BookOpen,
  MessageSquare,
  Mic,
  Volume2,
  X,
  Zap,
} from "lucide-react-native";

import { rgbaToken } from "../../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

export type VoicePracticeStatus =
  "disconnected" | "connecting" | "ready" | "listening" | "speaking";

export type VoicePracticeTranscript = {
  id: string;
  text: string;
  isUser: boolean;
};

export type VoicePracticeStorySurfaceProps = {
  status?: VoicePracticeStatus;
  practiceMode?: "scenario" | "reading";
  topic?: string;
  tense?: string;
  transcripts?: VoicePracticeTranscript[];
  readingSources?: Array<{
    id: string;
    title: string;
    subtitle?: string;
    active?: boolean;
  }>;
  errorMessage?: string;
};

export function VoicePracticeStorySurface({
  status = "disconnected",
  practiceMode = "scenario",
  topic = "daily life",
  tense = "present",
  transcripts = [],
  readingSources = [],
  errorMessage,
}: VoicePracticeStorySurfaceProps) {
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <View
      className="flex-1 bg-surface-canvas"
      style={[surfaces.page, themedStyles.shell]}
    >
      <View
        className="h-14 flex-row items-center justify-between px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View className="flex-row items-center">
          <Zap
            size={20}
            color={colors.text.primary}
            fill={status === "disconnected" ? "none" : colors.text.primary}
          />
          <Text className="text-text-primary font-bold ml-2 font-mono">
            NEURAL LINK
          </Text>
        </View>
        <View className="flex-row items-center">
          <View
            className="w-9 h-9 rounded-full items-center justify-center bg-surface-canvas border border-border-default mr-3"
            style={nativeWindFallbacks.borderDefault}
          >
            <Beaker size={16} color={colors.text.primary} />
          </View>
          <View
            style={[
              themedStyles.statusDot,
              status === "disconnected"
                ? themedStyles.dotDisconnected
                : status === "connecting"
                  ? themedStyles.dotConnecting
                  : themedStyles.dotReady,
            ]}
          />
          <Text className="text-text-muted text-xs uppercase font-bold">
            {status}
          </Text>
        </View>
      </View>

      <ScrollView
        className="flex-1 px-4 py-4"
        contentContainerStyle={themedStyles.transcriptContent}
      >
        {errorMessage ? (
          <View
            className="border rounded-2xl p-4 mb-4"
            style={nativeWindFallbacks.dangerSoft}
          >
            <Text className="text-action-destructive-bg font-bold mb-1">
              Connection interrupted
            </Text>
            <Text className="text-action-destructive-bg text-xs leading-5">
              {errorMessage}
            </Text>
          </View>
        ) : null}

        {transcripts.length === 0 ? (
          <View style={themedStyles.emptyState}>
            <MessageSquare size={48} color={colors.text.muted} />
            <Text className="text-text-muted mt-4 text-center">
              Start the session to practice speaking.
            </Text>
          </View>
        ) : null}

        {transcripts.map((item) => (
          <View
            key={item.id}
            className={`mb-4 max-w-[85%] rounded-2xl p-4 ${item.isUser ? "self-end rounded-tr-none" : "self-start rounded-tl-none border border-border-default"}`}
            style={
              item.isUser
                ? themedStyles.userBubble
                : [nativeWindFallbacks.borderDefault, themedStyles.coachBubble]
            }
          >
            <Text
              style={[
                themedStyles.transcriptText,
                item.isUser ? themedStyles.userText : themedStyles.coachText,
              ]}
            >
              {item.text}
            </Text>
          </View>
        ))}
      </ScrollView>

      <View
        className="p-6 pb-8 bg-surface-card border-t border-border-default items-center"
        style={nativeWindFallbacks.borderTopDefault}
      >
        {status === "disconnected" ? (
          <DisconnectedControls
            practiceMode={practiceMode}
            topic={topic}
            tense={tense}
            readingSources={readingSources}
          />
        ) : null}

        {status === "disconnected" ? (
          <Pressable
            className="w-full bg-action-primary-bg py-4 rounded-full flex-row items-center justify-center"
            style={themedStyles.connectButton}
          >
            <Mic size={24} color={colors.text.inverse} />
            <Text className="text-action-primary-fg font-bold text-lg ml-2">
              {practiceMode === "reading" ? "START READING MODE" : "CONNECT"}
            </Text>
          </Pressable>
        ) : (
          <View className="flex-row items-center gap-6 w-full justify-center">
            <View
              className="w-12 h-12 rounded-full bg-surface-raised border border-border-default items-center justify-center"
              style={nativeWindFallbacks.borderDefault}
            >
              <X size={20} color={colors.status.error} />
            </View>
            <View
              className="w-24 h-24 rounded-full items-center justify-center border-4"
              style={
                status === "listening"
                  ? nativeWindFallbacks.dangerSelected
                  : status === "speaking"
                    ? nativeWindFallbacks.infoSelected
                    : nativeWindFallbacks.primarySelected
              }
            >
              {status === "listening" ? (
                <Mic size={40} color={colors.status.error} />
              ) : status === "speaking" ? (
                <Volume2 size={40} color={colors.action.infoBg} />
              ) : (
                <Mic size={40} color={colors.text.primary} />
              )}
            </View>
            <View className="w-12 h-12" />
          </View>
        )}
        {status !== "disconnected" ? (
          <Text className="text-text-muted text-xs mt-4 font-mono">
            {status === "listening" ? "LISTENING..." : "HOLD TO SPEAK"}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function DisconnectedControls({
  practiceMode,
  topic,
  tense,
  readingSources,
}: {
  practiceMode: "scenario" | "reading";
  topic: string;
  tense: string;
  readingSources: Array<{
    id: string;
    title: string;
    subtitle?: string;
    active?: boolean;
  }>;
}) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  return (
    <View className="w-full mb-5">
      <Text className="text-text-muted text-[10px] uppercase font-bold mb-2">
        Practice Mode
      </Text>
      <View className="flex-row gap-2 mb-4">
        <ModeChip
          label="Scenario"
          active={practiceMode === "scenario"}
          tone="primary"
        />
        <ModeChip
          label="Reading-Linked"
          active={practiceMode === "reading"}
          tone="info"
        />
      </View>
      {practiceMode === "reading" ? (
        <View
          className="mb-4 rounded-2xl border border-border-default bg-surface-raised p-3"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-muted text-[10px] uppercase font-bold mb-2">
            Reading Source
          </Text>
          {readingSources.length === 0 ? (
            <View>
              <Text className="text-text-muted text-sm leading-6">
                No recent reading source yet. Open a reading session first, then
                come back for content-linked speaking practice.
              </Text>
              <View
                className="self-start mt-3 rounded-lg border border-border-default bg-surface-canvas px-3 py-2"
                style={nativeWindFallbacks.borderDefault}
              >
                <View className="flex-row items-center">
                  <BookOpen size={14} color={colors.text.primary} />
                  <Text className="text-text-primary text-xs font-bold uppercase ml-2">
                    Open Reading
                  </Text>
                </View>
              </View>
            </View>
          ) : (
            readingSources.map((source) => (
              <View
                key={source.id}
                className="rounded-xl border px-3 py-3 mb-2"
                style={
                  source.active
                    ? nativeWindFallbacks.infoSelected
                    : nativeWindFallbacks.borderDefault
                }
              >
                <Text
                  className="text-text-primary font-semibold"
                  numberOfLines={1}
                >
                  {source.title}
                </Text>
                {source.subtitle ? (
                  <Text
                    className="text-text-muted text-xs mt-1"
                    numberOfLines={1}
                  >
                    {source.subtitle}
                  </Text>
                ) : null}
              </View>
            ))
          )}
        </View>
      ) : (
        <>
          <Text className="text-text-muted text-[10px] uppercase font-bold mb-2">
            Scenario
          </Text>
          <View className="flex-row gap-2 mb-3">
            {[
              { key: "daily life", label: "Daily" },
              { key: "travel", label: "Travel" },
              { key: "work meeting", label: "Work" },
            ].map((option) => (
              <ModeChip
                key={option.key}
                label={option.label}
                active={topic === option.key}
                tone="primary"
              />
            ))}
          </View>
          <Text className="text-text-muted text-[10px] uppercase font-bold mb-2">
            Target Tense
          </Text>
          <View className="flex-row gap-2">
            {[
              { key: "present", label: "Present" },
              { key: "past", label: "Past" },
              { key: "future", label: "Future" },
            ].map((option) => (
              <ModeChip
                key={option.key}
                label={option.label}
                active={tense === option.key}
                tone="info"
              />
            ))}
          </View>
        </>
      )}
    </View>
  );
}

function ModeChip({
  label,
  active,
  tone,
}: {
  label: string;
  active: boolean;
  tone: "primary" | "info";
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  const activeStyle =
    tone === "primary"
      ? nativeWindFallbacks.primarySelected
      : nativeWindFallbacks.infoSelected;
  return (
    <View
      className="px-3 py-2 rounded-lg border"
      style={active ? activeStyle : nativeWindFallbacks.borderDefault}
    >
      <Text
        className={`text-[10px] font-bold uppercase ${active ? (tone === "primary" ? "text-action-primary-bg" : "text-action-info-bg") : "text-text-muted"}`}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  shell: { minHeight: 620 },
  transcriptContent: { paddingBottom: 20 },
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    marginTop: 80,
    opacity: 0.7,
  },
  userBubble: { backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.16) },
  coachBubble: { backgroundColor: colors.surface.raised },
  transcriptText: { fontSize: 15, lineHeight: 23 },
  userText: { color: colors.action.primaryBg },
  coachText: { color: colors.text.secondary },
  statusDot: { borderRadius: 999, height: 8, marginRight: 8, width: 8 },
  dotDisconnected: { backgroundColor: colors.status.error },
  dotConnecting: { backgroundColor: colors.status.warning },
  dotReady: { backgroundColor: colors.status.success },
  connectButton: {
    shadowColor: colors.action.primaryBg,
    shadowOpacity: 0.2,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
}));
