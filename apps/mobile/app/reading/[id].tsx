import {
  View,
  Text,
  ActivityIndicator,
  TouchableOpacity,
  Modal,
  Alert,
  ScrollView,
  Pressable,
} from "react-native";
import { useLocalSearchParams, Stack, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  useArticleReader,
  useCollocationLoader,
  filterCollocationsByLevel,
} from "@lumoralingo/shared";
import useWordExplainer from "../../src/hooks/useWordExplainer";
import type { LookupLoggedPayload } from "../../src/hooks/useWordExplainer";
import { proficiencyApi, apiDelete, apiGet, authService } from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { UniversalWebView } from "../../src/components/UniversalWebView";
import { generateArticleHTML } from "../../src/utils/htmlGenerator";
import {
  extractCustomWordbookHighlights,
  toCustomWordbookSet,
} from "../../src/utils/customWordbook";
import { DictionaryModal } from "../../src/components/DictionaryModal";
import { SentenceInspectorModal } from "../../src/components/SentenceInspectorModal";
import ImageLightbox from "../../src/components/ImageLightbox";
import CollocationLevelSwitch from "../../src/components/content/CollocationLevelSwitch";
import { trackEvent, trackScreenView } from "../../src/utils/analyticsTracker";
import { getApiBaseUrl } from "../../src/lib/platform-init";
import {
  playAuthenticatedTts,
  stopTtsPlayback,
} from "../../src/utils/ttsAudio";
import { useRef, useState, useEffect, useCallback, useMemo } from "react";
import {
  ChevronLeft,
  Settings,
  CheckCheck,
  X,
} from "lucide-react-native";
import { WebViewMessageEvent } from "react-native-webview";
import { Audio } from "expo-av";
import {
  filterOutMasteredLookupItems,
  mapReadingLookupLogsToItems,
  type ReadingLookupItem,
  type ReadingLookupLogItem,
  upsertLookupItem,
} from "../../src/features/reading/lookupItems";
import { buildReadingRenderArticle } from "../../src/features/reading/renderArticle";
import {
  buildJumpToSentenceScript,
  getResumeSentenceIndex,
} from "../../src/features/reading/resume";

const HIGHLIGHT_OPTIONS = [
  { label: "All Unknown", min: 0, max: 99999 },
  { label: "High Freq (1-3k)", min: 0, max: 3000 },
  { label: "Mid Freq (3-8k)", min: 3000, max: 8000 },
  { label: "Low Freq (8k+)", min: 8000, max: 99999 },
];

function hashSentenceForCache(sentence: string): string {
  return `${sentence.slice(0, 50).replace(/\s+/g, "_")}_${sentence.length}`;
}

function ReadingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();

  useEffect(() => {
    if (!id) return;
    trackScreenView("reading_detail", { content_id: id });
  }, [id]);

  // Hooks
  const { article, isLoading, tracker, refetch } = useArticleReader(id);

  const settings = useSettingsStore();
  const { collocationsMap, loadCollocations } = useCollocationLoader({
    enabled: !!article,
  });

  // State
  const [showHighlights, setShowHighlights] = useState(true);
  const [highlightOptionIndex, setHighlightOptionIndex] = useState(0);
  const [modalVisible, setModalVisible] = useState(false);
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [lookupVisible, setLookupVisible] = useState(false);
  const [lookupItems, setLookupItems] = useState<ReadingLookupItem[]>([]);
  const [lookupLoadFailed, setLookupLoadFailed] = useState(false);
  const [suppressedLookupTexts, setSuppressedLookupTexts] = useState<string[]>(
    [],
  );
  const [accessToken, setAccessToken] = useState("");
  const [rawCollocationsBySentence, setRawCollocationsBySentence] = useState<
    Record<string, any[]>
  >({});
  const [isInitialContentReady, setIsInitialContentReady] = useState(false);

  // Sentence Inspector State
  const [inspectorVisible, setInspectorVisible] = useState(false);
  const [selectedSentence, setSelectedSentence] = useState<string | null>(null);

  // Image Lightbox State
  const [lightboxVisible, setLightboxVisible] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);

  // Audio Ref
  const audioRef = useRef<Audio.Sound | null>(null);

  const webViewRef = useRef<any>(null);
  const resumedSourceRef = useRef<string | null>(null);

  // Cleanup audio on unmount
  useEffect(() => {
    return () => {
      void stopTtsPlayback(audioRef.current);
      audioRef.current = null;
    };
  }, []);

  const allSentences = useMemo(() => {
    if (!article?.blocks) return [] as string[];
    const sentences: string[] = [];
    article.blocks.forEach((block) => {
      if (block.type === "paragraph" && Array.isArray(block.sentences)) {
        block.sentences.forEach((sentence) => {
          if (sentence && sentence.trim()) {
            sentences.push(sentence);
          }
        });
      }
    });
    return sentences;
  }, [article?.blocks]);

  const articleSourceId = useMemo(() => {
    if (article?.source_id) {
      return article.source_id;
    }
    return id || "";
  }, [article?.source_id, id]);

  const suppressedLookupTextSet = useMemo(
    () => new Set(suppressedLookupTexts),
    [suppressedLookupTexts],
  );

  const resolveSentenceIndex = useCallback(
    (sentence: string) => {
      const normalizedSentence = sentence.replace(/\s+/g, " ").trim();
      if (!normalizedSentence) {
        return 0;
      }

      const index = allSentences.findIndex(
        (candidate) =>
          candidate.replace(/\s+/g, " ").trim() === normalizedSentence,
      );
      return index >= 0 ? index : 0;
    },
    [allSentences],
  );

  const loadLookupItems = useCallback(
    async (sourceId: string) => {
      const normalizedSourceId = sourceId.trim();
      if (!normalizedSourceId) {
        setLookupItems([]);
        setLookupLoadFailed(false);
        return;
      }

      try {
        const params = new URLSearchParams({
          source_id: normalizedSourceId,
          limit: "200",
          offset: "0",
        });
        const logs = (await apiGet(
          `/api/vocabulary/logs?${params.toString()}`,
        )) as ReadingLookupLogItem[];
        const mapped = filterOutMasteredLookupItems(
          mapReadingLookupLogsToItems(logs, resolveSentenceIndex, sourceId),
        );
        setLookupItems(mapped);
        setLookupLoadFailed(false);
      } catch (error) {
        console.error("Failed to load reading lookup logs", error);
        setLookupItems([]);
        setLookupLoadFailed(true);
      }
    },
    [resolveSentenceIndex],
  );

  const handleLookupLogged = useCallback(
    (payload: LookupLoggedPayload) => {
      const sourceId = (payload.sourceId || articleSourceId || "").trim();
      if (!sourceId || sourceId !== articleSourceId.trim()) {
        return;
      }
      void loadLookupItems(sourceId);
    },
    [articleSourceId, loadLookupItems],
  );

  const explainer = useWordExplainer({ onLookupLogged: handleLookupLogged });

  const renderArticle = useMemo(
    () =>
      buildReadingRenderArticle(
        article,
        lookupItems,
        suppressedLookupTextSet,
      ),
    [article, lookupItems, suppressedLookupTextSet],
  );

  const resumeSentenceIndex = useMemo(
    () => getResumeSentenceIndex(renderArticle),
    [renderArticle],
  );

  useEffect(() => {
    setIsInitialContentReady(false);
    setRawCollocationsBySentence({});
  }, [article?.source_id]);

  useEffect(() => {
    setLookupVisible(false);
    setLookupItems([]);
    setLookupLoadFailed(false);
    setSuppressedLookupTexts([]);
    resumedSourceRef.current = null;
  }, [articleSourceId]);

  useEffect(() => {
    let cancelled = false;

    const loadAccessToken = async () => {
      try {
        const token = await authService.getAccessToken();
        if (!cancelled) {
          setAccessToken(token?.trim() || "");
        }
      } catch {
        if (!cancelled) {
          setAccessToken("");
        }
      }
    };

    void loadAccessToken();

    return () => {
      cancelled = true;
    };
  }, [articleSourceId]);

  useEffect(() => {
    if (!articleSourceId) {
      return;
    }

    void loadLookupItems(articleSourceId);
  }, [articleSourceId, loadLookupItems]);

  useEffect(() => {
    let cancelled = false;

    const hydrateCollocationsSnapshot = async () => {
      if (!allSentences.length) {
        setRawCollocationsBySentence({});
        setIsInitialContentReady(true);
        return;
      }

      await loadCollocations(allSentences);
      if (cancelled) return;

      const next: Record<string, any[]> = {};
      allSentences.forEach((sentence) => {
        const key = hashSentenceForCache(sentence);
        next[sentence] = collocationsMap.get(key) || [];
      });
      setRawCollocationsBySentence(next);
      setIsInitialContentReady(true);
    };

    const withTimeout = async () => {
      const timeout = new Promise<void>((resolve) => {
        setTimeout(resolve, 800);
      });

      await Promise.race([hydrateCollocationsSnapshot(), timeout]);

      if (!cancelled) {
        setIsInitialContentReady(true);
      }
    };

    void withTimeout();

    return () => {
      cancelled = true;
    };
  }, [allSentences, loadCollocations, collocationsMap]);

  const collocationDisplayLevel = settings.collocationDisplayLevel || "core";
  const setCollocationDisplayLevel = settings.setCollocationDisplayLevel;

  const collocationsBySentence = useMemo(() => {
    const result: Record<string, any[]> = {};
    Object.entries(rawCollocationsBySentence).forEach(([sentence, loaded]) => {
      result[sentence] = filterCollocationsByLevel(
        loaded,
        collocationDisplayLevel,
      );
    });
    return result;
  }, [rawCollocationsBySentence, collocationDisplayLevel]);

  const activeWordbookSet = useMemo(
    () => toCustomWordbookSet(settings.activeWordbookWords),
    [settings.activeWordbookWords],
  );

  const activeWordbookHighlights = useMemo(() => {
    if (!article?.content || activeWordbookSet.size === 0) {
      return new Set<string>();
    }
    return extractCustomWordbookHighlights(article.content, activeWordbookSet);
  }, [activeWordbookSet, article?.content]);

  const htmlContent = useMemo(() => {
    if (!renderArticle) return undefined;
    return generateArticleHTML(
      renderArticle,
      showHighlights,
      getApiBaseUrl(),
      HIGHLIGHT_OPTIONS[highlightOptionIndex],
      collocationsBySentence,
      activeWordbookHighlights,
      accessToken,
    );
  }, [
    activeWordbookHighlights,
    renderArticle,
    showHighlights,
    highlightOptionIndex,
    collocationsBySentence,
    accessToken,
  ]);

  // Generate HTML source with stable reference
  const htmlSource = useMemo(
    () => (htmlContent ? { html: htmlContent } : undefined),
    [htmlContent],
  );

  // Handle WebView Messages
  const handleMessage = (event: WebViewMessageEvent) => {
    try {
      const data = JSON.parse(event.nativeEvent.data);

      switch (data.type) {
        case "wordClick":
          const { word, sentence } = data.payload;
          handleWordClick(word, sentence);
          break;
        case "sentenceClick":
          const { text } = data.payload;
          handleSentenceClick(text);
          break;
        case "imageClick":
          if (data.payload.src) {
            setLightboxImage(data.payload.src);
            setLightboxVisible(true);
          }
          break;
        case "sentenceView":
          tracker.onSentenceView(data.payload);
          break;
      }
    } catch (e) {
      console.warn("Failed to parse WebView message", e);
    }
  };

  const handleWordClick = (word: string, sentence: string) => {
    const normalizedText = word.toLowerCase().trim();
    const normalizedSourceId = articleSourceId.trim();
    const sentenceIndex = resolveSentenceIndex(sentence);

    trackEvent({
      event_name: "reading_word_tap",
      module: "reading",
      action: "word_tap",
      source_type: "reading",
      content_id: id,
      attributes: { word },
    });
    tracker.onWordClick();
    setModalVisible(true);

    if (settings.autoPronounce) {
      playTtsAudio(word);
    }

    if (normalizedText && normalizedSourceId) {
      setLookupItems((prev) =>
        upsertLookupItem(prev, {
          key: `temp:${normalizedSourceId}:${sentenceIndex}:${normalizedText}`,
          text: normalizedText,
          sentence,
          sentenceIndex,
          sourceId: normalizedSourceId,
        }),
      );
      setLookupLoadFailed(false);
    }

    explainer.handleWordClick(word, sentence, undefined, {
      sourceType: "epub",
      sourceId: normalizedSourceId || null,
    });
  };

  const handleSentenceClick = (text: string) => {
    trackEvent({
      event_name: "reading_sentence_tap",
      module: "reading",
      action: "sentence_tap",
      source_type: "reading",
      content_id: id,
    });
    setSelectedSentence(text);
    setInspectorVisible(true);
  };

  const playTtsAudio = useCallback(async (text: string) => {
    if (!text) return;
    try {
      audioRef.current = await playAuthenticatedTts(text, audioRef.current);
    } catch (e) {
      console.error("TTS playback failed", e);
    }
  }, []);

  const handleMarkAsKnown = useCallback(async (word: string) => {
    const lowerWord = word.toLowerCase();
    try {
      await proficiencyApi.updateWordStatus(lowerWord, "mastered");
      handleCloseModal();
    } catch (e) {
      console.error("Failed to mark as known", e);
      Alert.alert("Error", "Failed to mark word as known");
    }
  }, []);

  const handleAddToReview = useCallback(async (word: string) => {
    const lowerWord = word.toLowerCase();
    try {
      await proficiencyApi.updateWordStatus(lowerWord, "learning");
      handleCloseModal();
    } catch (e) {
      console.error("Failed to add word to review", e);
      Alert.alert("Error", "Failed to add word to review");
    }
  }, []);

  const handleCloseModal = () => {
    setModalVisible(false);
    explainer.closeInspector();
  };

  const handleLookupPress = useCallback((item: ReadingLookupItem) => {
    setLookupVisible(false);
    webViewRef.current?.injectJavaScript(
      buildJumpToSentenceScript(item.sentenceIndex),
    );
  }, []);

  const handleReaderLoadEnd = useCallback(() => {
    const normalizedSourceId = articleSourceId.trim();
    if (!normalizedSourceId || resumeSentenceIndex === null) {
      return;
    }
    if (resumedSourceRef.current === normalizedSourceId) {
      return;
    }

    webViewRef.current?.injectJavaScript(
      buildJumpToSentenceScript(resumeSentenceIndex),
    );
    resumedSourceRef.current = normalizedSourceId;
  }, [articleSourceId, resumeSentenceIndex]);

  const handleDeleteLookupItem = useCallback(
    async (item: ReadingLookupItem) => {
      const normalizedText = item.text.toLowerCase().trim();
      const previousItems = lookupItems;

      setLookupItems((prev) => prev.filter((entry) => entry.key !== item.key));
      setSuppressedLookupTexts((prev) =>
        prev.includes(normalizedText) ? prev : [...prev, normalizedText],
      );

      if (!item.id) {
        return;
      }

      try {
        await apiDelete(`/api/vocabulary/logs/${item.id}`);
        void refetch();
      } catch (error) {
        console.error("Failed to delete lookup", error);
        setLookupItems(previousItems);
        setSuppressedLookupTexts((prev) =>
          prev.filter((entry) => entry !== normalizedText),
        );
        Alert.alert("Error", "Failed to delete lookup record.");
      }
    },
    [lookupItems, refetch],
  );

  const handleSweep = async () => {
    if (!article?.highlightSet) return;

    // Calculate words to sweep based on current filter
    const filter = HIGHLIGHT_OPTIONS[highlightOptionIndex];
    const wordsToSweep = Object.keys(article.highlightSet).filter((word) => {
      const rank = article.highlightSet![word];
      return rank >= filter.min && rank < filter.max;
    });

    if (wordsToSweep.length === 0) {
      Alert.alert("No Words", "No words match current filter to sweep.");
      return;
    }

    Alert.alert(
      "Sweep Words",
      `Mark ${wordsToSweep.length} visible highlights as Known?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Sweep",
          style: "destructive",
          onPress: async () => {
            setSettingsVisible(false);
            try {
              await proficiencyApi.sweep(wordsToSweep, []);
              trackEvent({
                event_name: "reading_sweep_highlights",
                module: "reading",
                action: "sweep_highlights",
                source_type: "reading",
                content_id: id,
                count: wordsToSweep.length,
              });
              // Refresh article to clear highlights
              refetch();
            } catch (e) {
              console.error(e);
              Alert.alert("Error", "Failed to sweep words.");
            }
          },
        },
      ],
    );
  };

  if (isLoading || !article || !isInitialContentReady) {
    return (
      <View className="flex-1 justify-center items-center bg-bg-base">
        <ActivityIndicator size="large" color="#1b1f24" />
      </View>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <Stack.Screen options={{ headerShown: false }} />

      {/* Custom Header */}
      <View className="h-14 flex-row items-center justify-between px-4 border-b border-border bg-bg-surface z-10">
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft color="#4b5563" size={24} />
        </TouchableOpacity>

        <Text
          className="text-text-primary font-bold font-sans text-sm flex-1 mx-2"
          numberOfLines={1}
          ellipsizeMode="tail"
          allowFontScaling={false}
          style={{ minWidth: 0 }}
        >
          {article.title}
        </Text>

        <View className="flex-row items-center shrink-0">
          <TouchableOpacity
            className="p-2 mr-1"
            onPress={() => {
              // Construct source_id from article or URL params
              let studySourceId: string;

              if (article?.source_id) {
                studySourceId = article.source_id;
              } else if (id && id.startsWith("epub:")) {
                // Construct from current URL id
                studySourceId = id;
              } else if (
                article?.metadata?.filename &&
                article?.id !== undefined
              ) {
                // Fallback: construct from metadata
                studySourceId = `epub:${article.metadata.filename}:${article.id}`;
              } else {
                console.error(
                  "[ReadingScreen] Cannot determine source_id for study",
                );
                return;
              }

              router.push(`/study/${encodeURIComponent(studySourceId)}`);
              trackEvent({
                event_name: "reading_open_sentence_study",
                module: "reading",
                action: "open_sentence_study",
                source_type: "reading",
                content_id: studySourceId,
              });
            }}
          >
            <Text className="text-accent-primary font-bold text-xs">STUDY</Text>
          </TouchableOpacity>

          <TouchableOpacity
            className="p-2 mr-1"
            onPress={() => setLookupVisible(true)}
          >
            <Text className="text-text-secondary font-bold text-[11px]">
              LOOKUPS
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            className="p-2"
            onPress={() => setSettingsVisible(true)}
          >
            <Settings color="#4b5563" size={24} />
          </TouchableOpacity>
        </View>
      </View>

      {/* WebView */}
      <View className="flex-1 bg-bg-base">
        <UniversalWebView
          ref={webViewRef}
          source={htmlSource}
          onMessage={handleMessage}
          onLoadEnd={handleReaderLoadEnd}
          javaScriptEnabled={true}
          domStorageEnabled={true}
          originWhitelist={["*"]}
          style={{ backgroundColor: "#f4f5f7" }}
          containerStyle={{ backgroundColor: "#f4f5f7" }}
        />
      </View>

      {/* Settings Modal */}
      <Modal
        animationType="slide"
        transparent={true}
        visible={settingsVisible}
        onRequestClose={() => setSettingsVisible(false)}
      >
        <View className="flex-1 justify-end bg-black/50">
          <View className="bg-bg-surface rounded-t-3xl p-6 border-t border-border-default">
            <View className="flex-row justify-between items-center mb-6">
              <Text className="text-xl font-bold font-serif text-text-primary">
                Reading Settings
              </Text>
              <TouchableOpacity onPress={() => setSettingsVisible(false)}>
                <X size={24} color="#6b7280" />
              </TouchableOpacity>
            </View>

            {/* Toggle Highlights */}
            <View className="flex-row justify-between items-center mb-6">
              <Text className="text-text-secondary text-base">
                Show Highlights
              </Text>
              <TouchableOpacity
                onPress={() => setShowHighlights(!showHighlights)}
                className={`w-12 h-7 rounded-full p-1 ${showHighlights ? "bg-accent-primary" : "bg-bg-elevated border border-border-default"}`}
              >
                <View
                  className={`w-5 h-5 rounded-full bg-white shadow-sm ${showHighlights ? "self-end" : "self-start"}`}
                />
              </TouchableOpacity>
            </View>

            <Text className="text-text-muted text-xs font-bold uppercase mb-3">
              Collocations
            </Text>
            <View className="mb-6">
              <CollocationLevelSwitch
                value={collocationDisplayLevel}
                onChange={setCollocationDisplayLevel}
              />
            </View>

            {/* Filter Options */}
            <Text className="text-text-muted text-xs font-bold uppercase mb-3">
              Highlight Filter
            </Text>
            <View className="flex-row flex-wrap gap-2 mb-8">
              {HIGHLIGHT_OPTIONS.map((opt, i) => (
                <TouchableOpacity
                  key={i}
                  onPress={() => setHighlightOptionIndex(i)}
                  className={`px-3 py-2 rounded-lg border ${
                    highlightOptionIndex === i
                      ? "bg-accent-primary/10 border-accent-primary"
                      : "bg-bg-elevated border-border-default"
                  }`}
                >
                  <Text
                    className={`text-xs font-bold ${
                      highlightOptionIndex === i
                        ? "text-accent-primary"
                        : "text-text-secondary"
                    }`}
                  >
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Sweep Action */}
            <TouchableOpacity
              onPress={handleSweep}
              className="bg-bg-elevated border border-border-default p-4 rounded-xl flex-row items-center justify-center mb-4"
            >
              <CheckCheck size={20} color="#1b1f24" />
              <Text className="text-text-primary font-bold ml-2">
                Sweep Visible Highlights
              </Text>
            </TouchableOpacity>

            <Text className="text-text-muted text-xs text-center">
              Marks all currently highlighted words as known.
            </Text>
          </View>
        </View>
      </Modal>

      <Modal
        animationType="slide"
        transparent={true}
        visible={lookupVisible}
        onRequestClose={() => setLookupVisible(false)}
      >
        <View className="flex-1 justify-end">
          <Pressable
            className="absolute inset-0 bg-black/50"
            onPress={() => setLookupVisible(false)}
          />
          <View className="bg-bg-surface rounded-t-3xl p-6 border-t border-border-default">
            <View className="flex-row justify-between items-center mb-4">
              <View>
                <Text className="text-xl font-bold font-serif text-text-primary">
                  Lookups
                </Text>
                <Text className="text-text-muted text-xs mt-1">
                  Collected reading lookups for this article.
                </Text>
              </View>
              <TouchableOpacity onPress={() => setLookupVisible(false)}>
                <X size={24} color="#6b7280" />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 420 }}>
              {lookupItems.map((item) => (
                <View
                  key={item.key}
                  className="flex-row items-start border border-border-default rounded-2xl bg-bg-elevated px-4 py-3 mb-3"
                >
                  <TouchableOpacity
                    className="flex-1 pr-3"
                    onPress={() => handleLookupPress(item)}
                  >
                    <View className="flex-row items-center justify-between">
                      <Text className="text-text-primary font-bold text-sm">
                        {item.text}
                      </Text>
                      {item.count > 1 ? (
                        <Text className="text-text-muted text-[11px] font-bold uppercase">
                          {item.count}x
                        </Text>
                      ) : null}
                    </View>
                    <Text
                      className="text-text-secondary text-xs mt-2"
                      numberOfLines={2}
                    >
                      {item.sentence || "Jump back to this sentence."}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    className="p-1"
                    onPress={() => {
                      void handleDeleteLookupItem(item);
                    }}
                  >
                    <X size={18} color="#6b7280" />
                  </TouchableOpacity>
                </View>
              ))}

              {lookupItems.length === 0 ? (
                <View className="border border-border-default rounded-2xl bg-bg-elevated px-4 py-5">
                  <Text className="text-text-secondary text-sm text-center">
                    {lookupLoadFailed
                      ? "Could not load lookup history right now."
                      : "No lookups yet for this article."}
                  </Text>
                </View>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Dictionary Modal */}
      <DictionaryModal
        visible={modalVisible}
        onClose={handleCloseModal}
        inspectorData={explainer.inspectorData}
        contextExplanation={explainer.contextExplanation}
        isInspecting={explainer.isInspecting}
        isExplaining={explainer.isExplaining}
        selectedWord={explainer.selectedWord}
        isPhrase={explainer.isPhrase}
        explainStyle={explainer.explainStyle}
        generatedImage={explainer.generatedImage}
        isGeneratingImage={explainer.isGeneratingImage}
        imagePrompt={explainer.imagePrompt}
        onExplainStyle={explainer.changeExplainStyle}
        onGenerateImage={explainer.generateImage}
        onMarkAsKnown={handleMarkAsKnown}
        onAddToReview={handleAddToReview}
        onPlayAudio={playTtsAudio}
        currentSentenceContext={explainer.currentSentenceContext}
      />

      {/* Sentence Inspector Modal */}
      <SentenceInspectorModal
        visible={inspectorVisible}
        onClose={() => setInspectorVisible(false)}
        sentence={selectedSentence}
      />

      {/* Image Lightbox */}
      <ImageLightbox
        visible={lightboxVisible}
        imageUrl={lightboxImage}
        onClose={() => setLightboxVisible(false)}
      />
    </SafeAreaView>
  );
}

export default ReadingScreen;
