import { memo, useCallback, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Image } from "expo-image";
import { Clock, Mic, MicOff, Phone, Video, VideoOff, Volume2, type LucideIcon } from "lucide-react-native";
import { cameraGroupLabel, cameraPreviewHint, frameLabel, labCallControls, labToolList, messageLabel, useAssistantHistoryScroll, type AssistantController, type CameraGroup, type ToolUse, type View as AssistantView } from "@lumoralingo/shared/assistant";
import { HeaderBackButton } from "../../../components/ui/HeaderBackButton";
import { IconButton } from "../../../components/ui/IconButton";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { SettingsActionButton } from "../../settings/ExpoSettingsControls";

const ToolRow = memo(function ToolRow({tool, onInspect}: {tool: ToolUse; onInspect(): void}) {
  const [expanded, setExpanded] = useState(false);
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{expanded}} accessibilityHint="Show or hide tool input and output"
      onPress={() => { if (!expanded) onInspect(); setExpanded(!expanded); }} className="min-h-11 flex-row items-center gap-2">
      <Text className="text-text-muted">{expanded ? "▾" : "▸"}</Text>
      <Text className="flex-shrink font-mono text-sm text-text-primary">{tool.name}</Text>
      <Text className="text-xs text-text-secondary">{tool.output?.status ?? "running"}</Text>
    </Pressable>
    {expanded && <View className="gap-1 pb-2">
      <Text className="font-semibold text-text-secondary">Input</Text>
      <Text selectable className="font-mono text-xs text-text-primary">{tool.input === undefined ? "Input not received." : JSON.stringify(tool.input, null, 2)}</Text>
      <Text className="font-semibold text-text-secondary">Output</Text>
      <Text selectable className="font-mono text-xs text-text-primary">{tool.output === undefined ? "Waiting for result…" : JSON.stringify(tool.output, null, 2)}</Text>
    </View>}
  </View>;
});

const FrameRow = memo(function FrameRow({group, onInspect}: {group: CameraGroup; onInspect(): void}) {
  const [expanded, setExpanded] = useState(false);
  const [fitWidth, setFitWidth] = useState(false);
  const {scale} = useWindowDimensions();
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{expanded}} accessibilityHint="Show or hide sent frames and receipts"
      onPress={() => { if (!expanded) onInspect(); setExpanded(!expanded); }} className="min-h-11 flex-row items-center gap-2">
      <Text className="text-text-muted">{expanded ? "▾" : "▸"}</Text>
      <Text className="flex-shrink text-sm text-text-primary">{cameraGroupLabel(group)}</Text>
    </Pressable>
    {expanded && <View className="gap-2">
      {group.frames.some(f => f.preview) && <View className="items-start gap-1">
        <SettingsActionButton size="sm" label={fitWidth ? "Show actual pixels" : "Fit to width"} onPress={() => setFitWidth(!fitWidth)} />
        <Text className="text-xs text-text-secondary">{cameraPreviewHint}</Text>
      </View>}
      {group.count > group.frames.length && <Text className="text-xs text-text-secondary">Showing the latest {group.frames.length} sends.</Text>}
      {group.frames.map(f => <View key={f.id} className="gap-1">
        <Text className="text-xs text-text-secondary">{frameLabel(f)}</Text>
        {f.preview && <Image source={{uri:f.preview}} cachePolicy="none" contentFit="contain"
          accessibilityLabel={`Sent camera frame, ${f.width} by ${f.height} pixels`}
          style={{width:fitWidth ? "100%" : f.width / scale, maxWidth:"100%", aspectRatio:f.width / f.height}} />}
      </View>)}
      {group.frames.some(f => !f.preview) && <Text className="text-xs text-text-secondary">Only the last four previews are kept while sharing.</Text>}
    </View>}
  </View>;
});

const ToolList = memo(function ToolList({actions, onInspect}: {actions: AssistantView["actions"]; onInspect(): void}) {
  const [expanded, setExpanded] = useState(false);
  const tools = labToolList(actions);
  const label = `${tools.length} tools in this scene`;
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{expanded}}
      className="min-h-11 flex-row items-center gap-2"
      onPress={() => { if (!expanded) onInspect(); setExpanded(!expanded); }}>
      <Text className="text-text-muted">{expanded ? "▾" : "▸"}</Text>
      <Text className="font-semibold text-text-primary">{label}</Text>
    </Pressable>
    {expanded && <View className="gap-2">{tools.map(({name, description}) => <View key={name}>
      <Text className="font-mono text-sm text-text-primary">{name}</Text>
      <Text className="text-sm text-text-secondary">{description}</Text>
    </View>)}</View>}
  </View>;
});

const layout = StyleSheet.create({
  floatingHistory: { position: "absolute", left: 12, right: 12, bottom: 12, maxWidth: 512, maxHeight: "45%" },
  floatingScroll: { flexGrow: 0, flexShrink: 1 },
  callButton: { width: 48, height: 48, borderRadius: 24, borderWidth: 0 },
  connectButton: { minHeight: 48, width: "100%", maxWidth: 360, borderRadius: 24 },
  receiver: { transform: [{rotate:"135deg"}] },
  pendingBadge: { position: "absolute", right: -5, bottom: -4, borderRadius: 8 },
});

function CallButton({label, icon: Icon, active, busy, disabled, hangUp, onPress}: {
  label: string; icon: LucideIcon; active?: boolean; busy?: boolean; disabled?: boolean; hangUp?: boolean; onPress(): void;
}) {
  const {colors: {action}} = useMobileTheme();
  const tone = hangUp ? "destructive" : active ? "primary" : "secondary";
  const backgroundColor = action[`${tone}Bg`], color = action[`${tone}Fg`];
  return <IconButton accessibilityLabel={label} onPress={onPress} disabled={disabled} busy={busy}
    className="active:opacity-70" style={[layout.callButton, {backgroundColor}]} icon={
      <View style={hangUp ? layout.receiver : undefined}>
        <Icon size={22} color={color} />
        {busy && <View style={[layout.pendingBadge, {backgroundColor}]}><Clock size={14} color={color} /></View>}
      </View>
    } />;
}

function HistoryPane({state, floating}: {state: AssistantView; floating: boolean}) {
  const {surfaces} = useMobileTheme();
  const scroll = useRef<ScrollView>(null);
  const viewport = useRef({contentHeight:0, viewportHeight:0, offsetY:0});
  const hasRows = state.timeline.length > 0;
  const toEnd = useCallback(() => scroll.current?.scrollToEnd({animated:false}), []);
  const {measure, inspect, jumpToLatest, showJump} = useAssistantHistoryScroll(hasRows, toEnd);
  const onScroll = ({nativeEvent}: NativeSyntheticEvent<NativeScrollEvent>) => {
    viewport.current = {
      contentHeight:nativeEvent.contentSize.height,
      viewportHeight:nativeEvent.layoutMeasurement.height,
      offsetY:nativeEvent.contentOffset.y,
    };
    measure("scroll", viewport.current);
  };

  return <View className={floating ? "min-h-0 overflow-hidden rounded-2xl border" : "min-h-0 flex-1"}
    style={floating ? [layout.floatingHistory, surfaces.softGlassCard] : undefined}>
    <ScrollView ref={scroll} testID="assistant-lab-history" className={floating ? undefined : "flex-1"}
      style={floating ? layout.floatingScroll : undefined} contentContainerStyle={{padding:floating ? 12 : 16, gap:8}}
      onScroll={onScroll} scrollEventThrottle={16} onScrollEndDrag={onScroll} onMomentumScrollEnd={onScroll}
      onContentSizeChange={(_, height) => { viewport.current.contentHeight = height; measure("layout", viewport.current); }}
      onLayout={({nativeEvent}) => { viewport.current.viewportHeight = nativeEvent.layout.height; measure("layout", viewport.current); }}>
      <ToolList actions={state.actions} onInspect={inspect} />
      {hasRows && <View className="gap-3">
        <Text accessibilityRole="header" className="text-lg font-bold text-text-primary">Conversation</Text>
        {state.timeline.map(entry => entry.kind === "message"
          ? <View key={`message:${entry.id}`}>
              <Text className="text-sm font-semibold text-text-secondary">{messageLabel(entry)}</Text>
              {!!entry.text && <Text selectable className="text-text-primary">{entry.text}</Text>}
            </View>
          : entry.kind === "camera" ? <FrameRow key={`camera:${entry.id}`} group={entry} onInspect={inspect} />
          : <ToolRow key={`tool:${entry.id}`} tool={entry} onInspect={inspect} />)}
      </View>}
    </ScrollView>
    {showJump && <View pointerEvents="box-none" className="absolute inset-x-0 bottom-2 items-center">
      <SettingsActionButton size="sm" label="Jump to latest" onPress={jumpToLatest} />
    </View>}
  </View>;
}

export function AssistantLabControls({controller, state, speakerActive, onToggleSpeaker, onBack, children}: {
  controller: AssistantController; state: AssistantView; speakerActive: boolean | null; onToggleSpeaker?(): void; onBack(): void; children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const ready = state.state === "ready";
  const camera = ready && !!state.camera;
  const call = labCallControls(state);
  return <View className="flex-1 bg-surface-canvas" style={{paddingTop:insets.top, paddingLeft:insets.left, paddingRight:insets.right}}>
    <View className="relative min-h-0 flex-1 overflow-hidden">
      {camera && <View pointerEvents="none" style={StyleSheet.absoluteFill}>{children}</View>}
      <View className={`mx-2 mt-1 shrink-0 flex-row items-center self-start rounded-full ${camera ? "bg-surface-card/90" : ""}`}>
        <HeaderBackButton accessibilityLabel="Go back" onPress={onBack} />
        {!!call.status && <Text accessibilityLiveRegion="polite" className="shrink pe-3 text-sm font-semibold text-text-secondary">{call.status}</Text>}
      </View>
      {/* iOS can retain the transcript's scroll offset after its rows disappear.
          Give the empty lobby a fresh scroll view, but keep live or retained history in place. */}
      <HistoryPane key={state.state === "idle" && !state.timeline.length ? "lobby" : "conversation"}
        state={state} floating={camera} />
    </View>
    <View testID="assistant-lab-session-controls" className="shrink-0 items-center gap-2 border-t border-border-default bg-surface-card px-4 pt-2"
      style={{paddingBottom:Math.max(8, insets.bottom)}}>
      {ready && !state.cameraLimits && <Text className="text-center text-sm text-text-secondary">Camera unavailable. Use a camera-enabled local lab server and QA build.</Text>}
      {onToggleSpeaker && ready && !state.mic && !state.micStarting &&
        <SettingsActionButton size="sm" label="Resume call audio" onPress={() => void controller.micOn()} />}
      {state.state === "idle" ? <SettingsActionButton variant="primary" style={layout.connectButton} label="Connect to Gemini with mic"
        onPress={() => void controller.start({withMicrophone:true})} /> : <View className="flex-row items-center justify-center gap-4">
        {onToggleSpeaker
          ? <CallButton label={speakerActive ? "Turn off speakerphone" : "Turn on speakerphone"} icon={Volume2}
              active={speakerActive === true} disabled={!ready || !state.mic || speakerActive === null} onPress={onToggleSpeaker} />
          : <CallButton {...call.mic} icon={state.mic ? Mic : MicOff}
              onPress={() => state.mic || state.micStarting ? controller.micOff() : void controller.micOn()} />}
        <CallButton {...call.camera} icon={state.cameraSharing ? Video : VideoOff}
          onPress={() => state.camera ? controller.cameraOff() : controller.cameraOn()} />
        <CallButton label={call.hangUpLabel} icon={Phone} hangUp onPress={() => controller.stop()} />
      </View>}
    </View>
  </View>;
}
