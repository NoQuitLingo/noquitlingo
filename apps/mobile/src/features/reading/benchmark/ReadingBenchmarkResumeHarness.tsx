import { useI18n } from "@noquitlingo/i18n/react";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Text, View } from "react-native";

import { normalizeArticleNodes } from "../native/normalizeArticleNodes";
import {
  NativeReadingRenderer,
  type NativeReadingRendererHandle,
} from "../native/NativeReadingRenderer";
import type { NativeReadingBenchmarkEvent } from "../native/types";
import {
  createReadingBenchmarkCollocationStore,
  type ReadingBenchmarkData,
} from "./readingBenchmarkData";

import { useMobileTheme } from "../../../theme/mobileThemeContext";
interface ReadingBenchmarkResumeHarnessProps {
  captureId: string;
  data: ReadingBenchmarkData;
  onBenchmarkEvent?: (event: NativeReadingBenchmarkEvent) => void;
}

const articleBootstrapDelayMs = 120;
const lookupBootstrapDelayMs = 280;
const restoreJumpDelayMs = 460;
const restoreSummaryDelayMs = 1300;

const getResumeTargets = (sentenceCount: number) => {
  const lastIndex = Math.max(0, sentenceCount - 1);
  return [0.25, 0.5, 0.75].map((ratio) =>
    Math.min(lastIndex, Math.max(0, Math.floor(lastIndex * ratio))),
  );
};

export function ReadingBenchmarkResumeHarness({
  captureId,
  data,
  onBenchmarkEvent,
}: ReadingBenchmarkResumeHarnessProps) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const rendererRef = useRef<NativeReadingRendererHandle>(null);
  const [articleReady, setArticleReady] = useState(false);
  const [lookupReady, setLookupReady] = useState(false);
  const [visibleSentenceIndex, setVisibleSentenceIndex] = useState<
    number | null
  >(null);
  const [viewableSentenceIndex, setViewableSentenceIndex] = useState<
    number | null
  >(null);
  const visibleSentenceRef = useRef<number | null>(null);
  const viewableSentenceRef = useRef<number | null>(null);
  const wordPressCountRef = useRef(0);
  const eventCountsRef = useRef<Record<string, number>>({});
  const restoreTargets = useMemo(
    () => getResumeTargets(data.allSentences.length),
    [data.allSentences.length],
  );
  const targetSentenceIndex = restoreTargets[1] ?? 0;
  const collocationStore = useMemo(
    () => createReadingBenchmarkCollocationStore("full"),
    [],
  );
  const renderArticle = lookupReady ? data.renderArticle : data.article;
  const normalized = useMemo(
    () => normalizeArticleNodes(renderArticle),
    [renderArticle],
  );
  const highlightSet = useMemo(
    () => new Set(Object.keys(renderArticle.highlightSet || {})),
    [renderArticle.highlightSet],
  );

  const logBootstrap = useCallback(
    (phase: string) => {
      console.info(
        "[ReadingBenchmark] real-resume-bootstrap",
        JSON.stringify({
          captureId,
          phase,
          targetSentenceIndex,
          restoreTargets,
        }),
      );
    },
    [captureId, restoreTargets, targetSentenceIndex],
  );

  const handleBenchmarkEvent = useCallback(
    (event: NativeReadingBenchmarkEvent) => {
      eventCountsRef.current[event.type] =
        (eventCountsRef.current[event.type] ?? 0) + 1;
      onBenchmarkEvent?.(event);
    },
    [onBenchmarkEvent],
  );

  useEffect(() => {
    setArticleReady(false);
    setLookupReady(false);
    setVisibleSentenceIndex(null);
    setViewableSentenceIndex(null);
    visibleSentenceRef.current = null;
    viewableSentenceRef.current = null;
    wordPressCountRef.current = 0;
    eventCountsRef.current = {};
    logBootstrap("pending");

    const timers = [
      setTimeout(() => {
        setArticleReady(true);
        logBootstrap("article-ready");
      }, articleBootstrapDelayMs),
      setTimeout(() => {
        setLookupReady(true);
        logBootstrap("lookup-logs-ready");
      }, lookupBootstrapDelayMs),
      setTimeout(() => {
        rendererRef.current?.jumpToSentence(targetSentenceIndex, {
          animated: false,
          align: "center",
        });
        logBootstrap("restore-jump");
      }, restoreJumpDelayMs),
      setTimeout(() => {
        console.info(
          "[ReadingBenchmark] real-resume-summary",
          JSON.stringify({
            captureId,
            targetSentenceIndex,
            restoreTargets,
            finalVisibleSentence: visibleSentenceRef.current,
            finalViewableSentence: viewableSentenceRef.current,
            sentenceDelta:
              visibleSentenceRef.current === null
                ? null
                : visibleSentenceRef.current - targetSentenceIndex,
            lookupReady: true,
            wordPressCount: wordPressCountRef.current,
            eventCounts: eventCountsRef.current,
          }),
        );
      }, restoreSummaryDelayMs),
    ];

    return () => {
      timers.forEach((timer) => clearTimeout(timer));
    };
  }, [captureId, logBootstrap, restoreTargets, targetSentenceIndex]);

  if (!articleReady) {
    return (
      <View style={{ flex: 1, justifyContent: "center", padding: 24 }}>
        <Text
          style={{
            color: colors.text.primary,
            fontSize: 18,
            fontWeight: "700",
          }}
        >
          {t("diagnostics:readingBenchmark.resume.title")}
        </Text>
        <Text style={{ color: colors.text.muted, marginTop: 8 }}>
          {t("diagnostics:readingBenchmark.resume.bootstrapping")}
        </Text>
      </View>
    );
  }

  return (
    <NativeReadingRenderer
      ref={rendererRef}
      nodes={normalized.nodes}
      sentenceToNodeIndex={normalized.sentenceToNodeIndex}
      collocationStore={collocationStore}
      criticalSentenceRange={{
        startIndex: Math.max(0, targetSentenceIndex - 8),
        endIndex: targetSentenceIndex + 8,
      }}
      richSentenceWindow={{
        centerIndex: visibleSentenceIndex,
        before: 6,
        after: 8,
      }}
      interactiveSentenceIndex={visibleSentenceIndex}
      sourceId={data.sourceId}
      baseUrl=""
      showHighlights
      highlightSet={highlightSet}
      studyWordSet={renderArticle.studyWordSet}
      studyPhraseSet={renderArticle.studyPhraseSet}
      knownWords={data.masteredLookupTexts}
      unclearSentenceMap={renderArticle.unclearSentenceMap}
      onBenchmarkEvent={handleBenchmarkEvent}
      onVisibleSentenceChange={(sentenceIndex) => {
        visibleSentenceRef.current = sentenceIndex;
        setVisibleSentenceIndex(sentenceIndex);
      }}
      onViewableSentenceAnchorChange={(sentenceIndex) => {
        viewableSentenceRef.current = sentenceIndex;
        setViewableSentenceIndex(sentenceIndex);
      }}
      onWordPress={() => {
        wordPressCountRef.current += 1;
      }}
    />
  );
}
