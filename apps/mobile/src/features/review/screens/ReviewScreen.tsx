import { View, Text, TouchableOpacity, ActivityIndicator, ScrollView, Modal, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useWordExplainer } from "@lumoralingo/shared";
import { useSettingsStore } from "@lumoralingo/store";
import { useRouter } from "expo-router";
import { RotateCcw, CheckCircle, Zap, Volume2, BookOpen, RefreshCw, X, Brain, Sparkles, Loader2, SkipForward, ArrowLeft } from "lucide-react-native";
import { useRef, useEffect, useCallback } from "react";
import type { AudioPlayer } from "expo-audio";
import {
  playAuthenticatedTts,
  stopTtsPlayback,
} from "../../../utils/ttsAudio";
import { mobileRoutes } from "../../../navigation/routes";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { surfaceStyles } from "../../../styles/surfaces";
import { SimpleMarkdown } from "../../../components/SimpleMarkdown";
import { useMobileReviewQueue } from "../hooks/useMobileReviewQueue";

const styles = StyleSheet.create({
  surfaceStrong: {
    backgroundColor: "rgba(249, 250, 251, 0.96)",
    borderWidth: 1,
    borderColor: "#e8ebf0",
  },
  surfaceSoft: {
    backgroundColor: "rgba(249, 250, 251, 0.92)",
    borderWidth: 1,
    borderColor: "#eef1f5",
  },
  reviewCardRadius: {
    borderRadius: 26,
  },
  cardShadow: {
    shadowColor: "#1b1f24",
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  reviewScrollContent: {
    flexGrow: 1,
    paddingBottom: 12,
  },
  reviewCardFill: {
    flexGrow: 1,
  },
  targetSentenceFrame: {
    flexGrow: 1,
    justifyContent: "center",
    minHeight: 260,
    paddingVertical: 32,
  },
  helpMarkdownText: {
    color: "#4b5563",
    fontSize: 14,
    lineHeight: 19,
  },
});

// --- Components ---

const NativeHighlightedSentence = ({ 
  text, 
  highlights = [], 
  clickable = false, 
  onWordClick 
}: { 
  text: string, 
  highlights?: string[], 
  clickable?: boolean, 
  onWordClick?: (word: string, context: string) => void 
}) => {
  if (!highlights || highlights.length === 0) {
    return <Text className="text-2xl text-text-primary font-serif leading-relaxed text-center">{text}</Text>;
  }

  const pattern = highlights.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const regex = new RegExp(`(${pattern})`, 'gi');
  const parts = text.split(regex);

  return (
    <Text className="text-2xl text-text-primary font-serif leading-relaxed text-center">
      {parts.map((part, i) => {
        const isHighlight = highlights.some(h => h.toLowerCase() === part.toLowerCase());
        if (isHighlight) {
          return (
            <Text
              key={i}
              className={`text-category-amber font-bold ${clickable ? 'underline' : ''}`}
              onPress={clickable && onWordClick ? () => onWordClick(part, text) : undefined}
            >
              {part}
            </Text>
          );
        }
        return <Text key={i}>{part}</Text>;
      })}
    </Text>
  );
};

// Simplified Word Inspector Modal
const InspectorModal = ({ 
  visible, 
  onClose, 
  data, 
  word,
  onPlayAudio 
}: { 
  visible: boolean, 
  onClose: () => void, 
  data: any, 
  word: string | null,
  onPlayAudio: (text: string) => void
}) => {
  if (!visible || !data) return null;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 justify-end bg-black/50">
        <View className="bg-bg-elevated rounded-t-3xl h-[80%] p-6 w-full">
           {/* Header */}
           <View className="flex-row justify-between items-center mb-6">
             <View className="flex-row items-baseline space-x-2">
               <Text className="text-3xl font-serif font-bold text-accent-primary">{data.headword || word}</Text>
               <TouchableOpacity onPress={() => onPlayAudio(data.headword || word)}>
                 <Volume2 size={20} color="#1b1f24" />
               </TouchableOpacity>
             </View>
             <TouchableOpacity onPress={onClose} className="p-2 bg-bg-surface rounded-full">
               <X size={24} color="#6b7280" />
             </TouchableOpacity>
           </View>

           <ScrollView showsVerticalScrollIndicator={false}>
             {/* Definitions */}
             {data.senses?.map((sense: any, idx: number) => (
                <View
                  key={idx}
                  className="mb-6 bg-bg-surface p-4 rounded-2xl"
                  style={[styles.surfaceStrong, styles.cardShadow]}
                >
                 {sense.grammar && (
                   <Text className="text-accent-info text-xs font-mono mb-1 bg-accent-info/10 self-start px-2 py-0.5 rounded">
                     {sense.grammar}
                   </Text>
                 )}
                 <Text className="text-text-primary text-base font-medium mb-2">{sense.definition}</Text>
                 {sense.chinese_definition && (
                   <Text className="text-text-secondary text-sm mb-3">{sense.chinese_definition}</Text>
                 )}
                 {/* Examples */}
                 {sense.examples?.slice(0, 2).map((ex: any, exIdx: number) => (
                   <View
                     key={exIdx}
                     className="pl-3 border-l-2 border-border-subtle mt-2"
                     style={nativeWindFallbacks.borderLeftSubtle}
                   >
                     <Text className="text-text-muted text-sm italic">{ex.text || ex}</Text>
                   </View>
                 ))}
               </View>
             ))}
           </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

export default function ReviewScreen() {
  const router = useRouter();
  const { 
    queue, loading, currentItem, currentIndex, stats,
    handleRating, handleUndoRedo, undoState,
    refreshQueue, startRandomReview, isRandomMode, isSubmitting,
    showContext, toggleContext, contextData, loadingContext,
    showHelpPanel, helpContent, helpStage, isLoadingHelp,
    handleForgot, handleHelpResponse, handleSkipHelp
  } = useMobileReviewQueue();

  const {
    selectedWord,
    inspectorData,
    isInspecting,
    handleWordClick,
    closeInspector
  } = useWordExplainer();

  // Settings
  const { autoPronounce } = useSettingsStore();

  const backToReviewHub = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(mobileRoutes.tabReview({ tab: "sentence" }) as never);
  }, [router]);

  // Audio Logic
  const soundRef = useRef<AudioPlayer | null>(null);

  const playAudio = useCallback(async (text: string) => {
    try {
      soundRef.current = await playAuthenticatedTts(
        text,
        soundRef.current,
      );
    } catch (e) {
      console.error("Failed to play audio", e);
    }
  }, []);

  // Auto-pronounce on card change
  useEffect(() => {
    if (autoPronounce && currentItem?.sentence_text) {
      playAudio(currentItem.sentence_text);
    }
  }, [currentItem?.id, autoPronounce, playAudio]);

  useEffect(() => {
    return () => {
      void stopTtsPlayback(soundRef.current);
      soundRef.current = null;
    };
  }, []);

  if (loading) {
    return (
      <View
        className="flex-1 justify-center items-center bg-bg-base"
        style={surfaceStyles.page}
      >
        <ActivityIndicator color="#1b1f24" size="large" />
        <Text className="text-text-muted text-xs font-mono uppercase tracking-widest mt-3">
          Loading Queue...
        </Text>
      </View>
    );
  }

  if (queue.length === 0) {
    return (
      <SafeAreaView
        edges={["top", "left", "right"]}
        className="flex-1 bg-bg-base items-center justify-center p-6"
        style={surfaceStyles.page}
      >
        <TouchableOpacity
          className="absolute left-5 top-4 flex-row items-center rounded-full border border-border-default bg-bg-surface px-3 py-2"
          style={nativeWindFallbacks.borderDefault}
          onPress={backToReviewHub}
          accessibilityRole="button"
          accessibilityLabel="Back to review hub"
        >
          <ArrowLeft size={14} color="#4b5563" />
          <Text className="ml-1.5 text-text-secondary text-xs font-bold uppercase tracking-wide">
            Back
          </Text>
        </TouchableOpacity>
        <View
          className="w-24 h-24 rounded-full bg-accent-primary/5 border border-accent-primary/20 items-center justify-center mb-6"
          style={nativeWindFallbacks.primarySubtle}
        >
          <CheckCircle size={48} color="#1b1f24" />
        </View>
        <Text className="text-text-primary text-3xl font-serif mt-2">All Caught Up</Text>
        <Text className="text-text-secondary text-center mt-2 mb-8">
          You've completed your review queue for now. Outstanding effort!
        </Text>
        <View className="w-full gap-3">
          <TouchableOpacity
            className="flex-row items-center justify-center bg-accent-primary px-6 py-4 rounded-xl"
            onPress={startRandomReview}
          >
            <Zap size={16} color="#ffffff" />
            <Text className="text-text-inverse font-bold uppercase tracking-wide ml-2">Random Review</Text>
          </TouchableOpacity>
          <TouchableOpacity 
            className="flex-row items-center justify-center bg-bg-surface px-6 py-4 rounded-xl border border-border-default"
            style={nativeWindFallbacks.borderDefault}
            onPress={refreshQueue}
          >
            <RefreshCw size={16} color="#6b7280" />
            <Text className="text-text-primary font-bold uppercase tracking-wide ml-2">Refresh Queue</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  if (!currentItem) return null;

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-bg-base"
      style={surfaceStyles.page}
    >
      {/* Header */}
      <View
        className="flex-row justify-between items-center px-5 py-3 bg-bg-surface"
        style={styles.surfaceStrong}
      >
        <View className="flex-row items-center gap-3">
          <TouchableOpacity
            className="h-10 w-10 rounded-2xl bg-bg-elevated border border-border-default items-center justify-center"
            style={nativeWindFallbacks.borderDefault}
            onPress={backToReviewHub}
            accessibilityRole="button"
            accessibilityLabel="Back to review hub"
          >
            <ArrowLeft size={16} color="#4b5563" />
          </TouchableOpacity>
          <View className="flex-row items-center gap-2">
            <Brain size={14} color="#1b1f24" />
            <View>
              <Text className="text-text-primary text-xs font-bold uppercase tracking-widest">Review Queue</Text>
              <Text className="text-text-muted text-[10px] uppercase tracking-wide">
                 {currentIndex + 1} / {queue.length} • Due: {stats.due_items}
              </Text>
            </View>
          </View>
        </View>
      </View>

      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={styles.reviewScrollContent}
      >
        
        {/* Card */}
        <View
          className="bg-bg-surface p-6 min-h-[300px]"
          style={[
            styles.surfaceStrong,
            styles.reviewCardRadius,
            styles.cardShadow,
            !showHelpPanel && styles.reviewCardFill,
          ]}
        >
          
          {/* Card Header */}
          <View
            className="flex-row items-center justify-between mb-4 pb-3 border-b border-border-subtle"
            style={nativeWindFallbacks.borderBottomSubtle}
          >
            <View className="flex-1 mr-2 items-start">
              <View
                className="px-2 py-1 bg-bg-surface rounded-full border border-border-subtle flex-row items-center gap-1.5"
                style={nativeWindFallbacks.borderSubtle}
              >
                <Text className="text-[9px] font-mono text-text-muted uppercase tracking-widest">
                  Card <Text className="text-text-primary">{currentIndex + 1}</Text> / {queue.length}
                </Text>
                <View className="w-px h-3 bg-border-subtle" />
                <Text className="text-[9px] font-mono text-text-muted uppercase tracking-widest">
                  Pending <Text className="text-text-primary">{queue.length}</Text>
                </Text>
              </View>
            </View>
            <View className="shrink-0 flex-row items-center gap-1.5">
              <TouchableOpacity
                className="w-8 h-8 rounded-lg bg-bg-surface border border-border-subtle items-center justify-center"
                style={nativeWindFallbacks.borderSubtle}
                onPress={() => playAudio(currentItem.sentence_text)}
              >
                <Volume2 size={15} color="#6b7280" />
              </TouchableOpacity>
              <TouchableOpacity
                className={`w-8 h-8 rounded-lg border items-center justify-center ${
                  showContext
                    ? "bg-accent-primary/10 border-accent-primary/30"
                    : "bg-bg-surface border-border-subtle"
                }`}
                style={
                  showContext
                    ? nativeWindFallbacks.primarySoft
                    : nativeWindFallbacks.borderSubtle
                }
                onPress={toggleContext}
                disabled={loadingContext}
              >
                {loadingContext ? (
                  <ActivityIndicator size="small" color="#2563eb" />
                ) : (
                  <BookOpen size={13} color={showContext ? "#2563eb" : "#6b7280"} />
                )}
              </TouchableOpacity>
              <TouchableOpacity
                className={`w-8 h-8 rounded-lg border items-center justify-center ${
                  isRandomMode || !undoState
                    ? "bg-bg-surface border-border-subtle opacity-45"
                    : undoState.mode === "redo"
                      ? "bg-accent-primary/10 border-accent-primary/30"
                      : "bg-bg-surface border-border-subtle"
                }`}
                style={
                  !isRandomMode && undoState?.mode === "redo"
                    ? nativeWindFallbacks.primarySoft
                    : nativeWindFallbacks.borderSubtle
                }
                disabled={isRandomMode || !undoState || isSubmitting}
                onPress={handleUndoRedo}
              >
                <RotateCcw
                  size={15}
                  color={undoState?.mode === "redo" ? "#1b1f24" : "#6b7280"}
                  style={undoState?.mode === "redo" ? { transform: [{ scaleX: -1 }] } : undefined}
                />
              </TouchableOpacity>
              <TouchableOpacity
                className="w-8 h-8 rounded-lg bg-bg-surface border border-border-subtle items-center justify-center"
                style={nativeWindFallbacks.borderSubtle}
                onPress={refreshQueue}
              >
                <RefreshCw size={15} color="#6b7280" />
              </TouchableOpacity>
            </View>
          </View>

          {/* Context View */}
          {showContext && contextData && (
             <View
               className="mb-6 p-4 bg-bg-elevated rounded-2xl border-b border-border-subtle"
               style={nativeWindFallbacks.borderBottomSubtle}
             >
                 {contextData.previous_sentence && <Text className="text-text-muted text-sm mb-2 opacity-60">{contextData.previous_sentence}</Text>}
                 <View
                   className="border-l-2 border-accent-info pl-3 my-2"
                   style={nativeWindFallbacks.infoLeftBorder}
                 >
                   <Text className="text-text-primary font-medium leading-6">{contextData.target_sentence}</Text>
                 </View>
                 {contextData.next_sentence && <Text className="text-text-muted text-sm mt-2 opacity-60">{contextData.next_sentence}</Text>}
              </View>
          )}

          {/* Target Sentence */}
          <View style={styles.targetSentenceFrame}>
            {currentItem.highlighted_items.length > 0 && (
              <View className="items-center mb-5">
                <View
                  className="px-3 py-1 rounded-full bg-accent-primary/10 border border-accent-primary/20 flex-row items-center gap-1.5"
                  style={nativeWindFallbacks.primarySubtle}
                >
                  <Sparkles size={12} color="#1b1f24" />
                  <Text className="text-accent-primary text-[10px] font-mono uppercase tracking-widest">
                    Tap highlights for definition
                  </Text>
                </View>
              </View>
            )}
            <NativeHighlightedSentence 
               text={currentItem.sentence_text} 
               highlights={currentItem.highlighted_items}
               clickable={true}
               onWordClick={handleWordClick}
            />
          </View>

          {/* Interval Info */}
          <View className="pt-4 items-center">
            <Text className="text-text-muted text-[10px] font-mono uppercase tracking-widest">
              {currentItem.repetition > 0
                ? `Rep: ${currentItem.repetition} • Int: ${Math.round(currentItem.interval_days)}d`
                : "First Review"}
            </Text>
          </View>
        </View>

        {/* Help Panel Content */}
        {showHelpPanel && (
           <View
             className="mt-6 bg-bg-elevated p-4 rounded-2xl"
             style={[styles.surfaceStrong, styles.cardShadow]}
           >
               <View className="flex-row items-center mb-2">
                  <Zap size={16} color="#F59E0B" />
                  <Text className="text-accent-warning font-bold ml-2 uppercase text-xs">AI Assistance (Stage {helpStage}/4)</Text>
               </View>
               {isLoadingHelp && !helpContent ? (
                 <View className="py-4 items-center">
                   <Loader2 size={20} color="#F59E0B" />
                 </View>
                ) : (
                   <SimpleMarkdown compact style={styles.helpMarkdownText}>
                     {helpContent}
                   </SimpleMarkdown>
                )}
            </View>
         )}

      </ScrollView>

      {/* Buttons Area */}
      <View className="px-4 pt-2 pb-4">
         {showHelpPanel ? (
           <View className="rounded-2xl bg-bg-surface p-2" style={styles.surfaceSoft}>
              <View className="flex-row space-x-4 mb-3">
                 <TouchableOpacity 
                   className="flex-1 bg-bg-surface py-4 rounded-xl items-center"
                   onPress={() => handleHelpResponse(false)} // Still Unclear / Next Stage
                 >
                    <Text className="text-text-primary font-bold">Still Unclear</Text>
                    <Text className="text-text-muted text-[10px] uppercase">Next Stage</Text>
                 </TouchableOpacity>
                  <TouchableOpacity 
                    className="flex-1 bg-accent-primary/10 border border-accent-primary/30 py-4 rounded-xl items-center"
                    style={nativeWindFallbacks.primarySoft}
                    onPress={() => handleHelpResponse(true)} // Remembered
                  >
                    <Text className="text-accent-primary font-bold">Remembered</Text>
                    <Text className="text-accent-primary/70 text-[10px] uppercase">Mark as Hard</Text>
                 </TouchableOpacity>
              </View>
              <TouchableOpacity onPress={handleSkipHelp} className="items-center flex-row gap-1">
                 <SkipForward size={12} color="#6b7280" />
                 <Text className="text-text-muted text-xs uppercase tracking-wider">Skip for now</Text>
              </TouchableOpacity>
            </View>
         ) : (
           <View
             className="flex-row justify-between space-x-4 rounded-2xl bg-bg-surface p-2"
             style={styles.surfaceSoft}
           >
               <TouchableOpacity 
                  className="flex-1 bg-accent-danger/10 py-4 rounded-2xl items-center justify-center border border-accent-danger/30"
                  style={nativeWindFallbacks.dangerSoft}
                  onPress={handleForgot}
               >
                 <RotateCcw color="#FF0055" size={24} />
                 <Text className="text-accent-danger text-xs mt-2 font-bold uppercase">Forgot</Text>
              </TouchableOpacity>

                <TouchableOpacity 
                   className="flex-1 bg-accent-primary/10 py-4 rounded-2xl items-center justify-center border border-accent-primary/30"
                   style={nativeWindFallbacks.primarySoft}
                   onPress={() => handleRating(3)}
                >
                  <CheckCircle color="#1b1f24" size={24} />
                  <Text className="text-accent-primary text-xs mt-2 font-bold uppercase">Remembered</Text>
               </TouchableOpacity>

               <TouchableOpacity 
                  className="flex-1 bg-accent-warning/10 py-4 rounded-2xl items-center justify-center border border-accent-warning/30"
                  style={nativeWindFallbacks.warningSoft}
                  onPress={() => handleRating(5)}
               >
                 <Zap color="#F59E0B" size={24} />
                 <Text className="text-accent-warning text-xs mt-2 font-bold uppercase">Easy</Text>
              </TouchableOpacity>
           </View>
         )}
      </View>

      {/* Word Inspector Modal */}
      <InspectorModal 
         visible={isInspecting} 
         onClose={closeInspector} 
         data={inspectorData}
         word={selectedWord}
         onPlayAudio={playAudio}
      />

    </SafeAreaView>
  );
}
