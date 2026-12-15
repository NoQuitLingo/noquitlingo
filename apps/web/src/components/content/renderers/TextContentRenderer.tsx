// apps/web/src/components/content/renderers/TextContentRenderer.tsx

import React, { useRef, useEffect, useCallback } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getMathImageCompanion,
  getSourceTextLayout,
} from "@lumoralingo/shared";
import { Loader2 } from "lucide-react";
import type {
  ContentRenderer,
  ContentRendererProps,
  ContentBundle,
} from "../types";
import { SentenceBlock, ImageBlock, HeadingBlock } from "../shared";
import {
  getSentenceInlineSpans,
  renderInlineTextRange,
} from "../shared/richText";
import { sliceBlocksForVisibleCount } from "./textProgressive";
import {
  getReadingSentenceStyle,
  getReadingTextStyle,
} from "../shared/sourceTextLayout";
import { buildContentImageUrl } from "../../../utils/mediaUrl";
import { resolveReadingClickAction } from "../../reading/clickDelegation";
import { MathImageCompanion } from "../../reading/MathImageCompanion";
import { TEXT_SOURCE_TYPES, type Collocation } from "../types";

type LegacySentenceItem = string | { text?: string };
type LegacyContentBundle = ContentBundle & {
  sentences?: LegacySentenceItem[];
};

const BATCH_SIZE = 20;
const EMPTY_COLLOCATIONS: Collocation[] = [];

/**
 * 文本内容渲染器
 *
 * 支持类型: epub, rss
 *
 * 功能:
 * - Block-based 渲染 (heading, paragraph, image, subtitle)
 * - 渐进加载
 * - 词汇高亮
 * - 搭配词组高亮 (通过 getCollocations 回调)
 * - 事件委托
 */
export class TextContentRenderer implements ContentRenderer {
  readonly name = "TextContentRenderer";

  canRender(bundle: ContentBundle): boolean {
    // 兼容处理：有些旧数据可能没有 blocks，但有 sentences
    // 或者 source_type 可能是 'epub:TheEconomist...' 这种复合格式
    const type = bundle.source_type?.split(":")[0] || "epub";
    return TEXT_SOURCE_TYPES.some((source) => source === type);
  }

  render(props: ContentRendererProps): React.ReactNode {
    return <TextContentRendererComponent {...props} />;
  }
}

// 内部组件
function TextContentRendererComponent({
  bundle,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  emphasizedStudyWordSet,
  emphasizedStudyPhraseSet,
  wordbookPhraseSet,
  knownWords,
  showHighlights = true,
  interactiveLookupScope = "all",
  getCollocations,
  unclearSentenceMap = {},
  onWordClick,
  onSentenceClick,
  onImageClick,
  tracker,
  trackerRef,
  visibleCount: initialVisibleCount,
}: ContentRendererProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const legacySentences = (bundle as LegacyContentBundle).sentences;
  const sentinelRef = useRef<HTMLDivElement>(null);
  const normalizedInitialVisibleCount = Math.max(
    initialVisibleCount || BATCH_SIZE,
    BATCH_SIZE,
  );
  const [visibleCount, setVisibleCount] = React.useState(
    normalizedInitialVisibleCount,
  );

  useEffect(() => {
    setVisibleCount(normalizedInitialVisibleCount);
  }, [bundle.id, normalizedInitialVisibleCount]);

  useEffect(() => {
    if (normalizedInitialVisibleCount > visibleCount) {
      setVisibleCount(normalizedInitialVisibleCount);
    }
  }, [normalizedInitialVisibleCount, visibleCount]);

  // 计算总内容数
  const totalContentCount = React.useMemo(() => {
    // 如果有 structured blocks
    if (bundle.blocks && bundle.blocks.length > 0) {
      return bundle.blocks.reduce((acc, block) => {
        if (block.type === "paragraph") {
          return acc + (block.sentences?.length || 0);
        }
        return acc;
      }, 0);
    }
    // 回退：如果只有 sentences（旧 API）
    return legacySentences?.length || 0;
  }, [bundle.blocks, legacySentences]);

  // 渐进加载
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisibleCount((prev) =>
            Math.min(prev + BATCH_SIZE, totalContentCount),
          );
        }
      },
      { rootMargin: "200px" },
    );

    if (sentinelRef.current) {
      observer.observe(sentinelRef.current);
    }

    return () => observer.disconnect();
  }, [totalContentCount]);

  // 句子可见性追踪
  useEffect(() => {
    if (!tracker && !trackerRef) return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const idx = (entry.target as HTMLElement).dataset.sentenceIdx;
            if (idx) {
              const parsedIdx = parseInt(idx, 10);
              if (!Number.isNaN(parsedIdx)) {
                trackerRef?.current?.onSentenceView(parsedIdx);
                tracker?.onSentenceView(parsedIdx);
              }
            }
          }
        });
      },
      { rootMargin: "0px", threshold: 0.5 },
    );

    const sentenceEls = containerRef.current?.querySelectorAll(
      "[data-sentence-idx]",
    );
    if (!sentenceEls) return () => observer.disconnect();
    sentenceEls.forEach((el) => observer.observe(el));

    return () => observer.disconnect();
  }, [totalContentCount, visibleCount, tracker, trackerRef]);

  // 事件委托处理点击
  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;

      const action = resolveReadingClickAction(
        target,
        e.currentTarget as HTMLElement,
      );
      if (!action) return;

      if (action.type === "sentence") {
        if (onSentenceClick) {
          onSentenceClick(action.sentence, {
            unclear_choice: action.unclearChoice,
          });
        }
        return;
      }

      if (action.word.length < 2) return;

      onWordClick?.(action.word, action.sentence, action.keyWord);
      trackerRef?.current?.onWordClick();
      tracker?.onWordClick();
    },
    [onWordClick, onSentenceClick, tracker, trackerRef],
  );

  // 构建图片 URL
  const buildImageUrl = useCallback(
    (imagePath: string) => {
      return buildContentImageUrl(bundle.id, imagePath, {
        kind: "epub",
        documentRevision:
          typeof bundle.metadata?.artifact_key === "string"
            ? bundle.metadata.artifact_key
            : undefined,
        imageDeliveryUrls: bundle.metadata?.image_delivery_urls,
      });
    },
    [
      bundle.id,
      bundle.metadata?.artifact_key,
      bundle.metadata?.image_delivery_urls,
    ],
  );

  // 渲染内容
  const renderBlocks = () => {
    // 1. 优先使用 Structured Blocks
    if (bundle.blocks && bundle.blocks.length > 0) {
      const visibleBlocks = sliceBlocksForVisibleCount(
        bundle.blocks,
        visibleCount,
      );
      let globalSentenceIndex = 0;

      return visibleBlocks.map((block, blockIdx) => {
        const sourceLayout = getSourceTextLayout(block);
        const sourceStyle = getReadingTextStyle(
          sourceLayout,
          block.semantic_role,
        );
        switch (block.type) {
          case "heading":
            return (
              <HeadingBlock
                key={`h-${blockIdx}`}
                text={block.text || ""}
                level={block.level || 2}
                inlineSpans={block.inline_spans}
                {...getSourceTextLayout(block)}
              />
            );

          case "horizontal_rule":
            return (
              <hr key={`hr-${blockIdx}`} className="my-8 border-border/70" />
            );

          case "image":
            return (
              <ImageBlock
                key={`i-${blockIdx}`}
                src={buildImageUrl(block.image_path || "")}
                alt={block.alt}
                caption={block.caption}
                onImageClick={onImageClick}
              />
            );

          case "paragraph": {
            const startIdx = globalSentenceIndex;
            const paragraphSentences = block.sentences || [];
            globalSentenceIndex += paragraphSentences.length;
            const companion = getMathImageCompanion(block);
            const mathImage = companion ? (
              <MathImageCompanion
                companion={companion}
                sourceId={bundle.id}
                documentRevision={
                  typeof bundle.metadata?.artifact_key === "string"
                    ? bundle.metadata.artifact_key
                    : undefined
                }
                imageDeliveryUrls={bundle.metadata?.image_delivery_urls}
              />
            ) : null;

            if (!paragraphSentences.length) {
              const text = block.text || "";
              if (!text) return null;
              const content = renderInlineTextRange(
                text,
                block.inline_spans,
                0,
                text.length,
                `p-${blockIdx}`,
              );
              if (
                block.white_space === "pre" ||
                block.semantic_role === "preformatted"
              ) {
                return (
                  <React.Fragment key={`p-${blockIdx}`}>
                    <pre
                      className="my-4 overflow-x-auto whitespace-pre-wrap rounded bg-surface-elevated p-4 font-mono text-sm leading-relaxed"
                      style={sourceStyle}
                    >
                      {content}
                    </pre>
                    {mathImage}
                  </React.Fragment>
                );
              }
              if (block.semantic_role === "blockquote") {
                return (
                  <blockquote
                    key={`p-${blockIdx}`}
                    className="my-4 border-s-2 border-border text-text-secondary"
                    style={sourceStyle}
                  >
                    {content}
                  </blockquote>
                );
              }
              return (
                <div key={`p-${blockIdx}`} className="mb-4" style={sourceStyle}>
                  {content}
                  {mathImage}
                </div>
              );
            }

            const sentenceContent = paragraphSentences.map(
              (sentence, sentIdx) => {
                const globalIdx = startIdx + sentIdx;
                const collocations =
                  getCollocations?.(sentence) || EMPTY_COLLOCATIONS;
                return (
                  <span
                    key={`s-${globalIdx}`}
                    data-sentence-idx={globalIdx}
                    data-sentence-text={sentence}
                    style={getReadingSentenceStyle(sourceLayout, sentIdx)}
                  >
                    <SentenceBlock
                      inline
                      text={sentence}
                      highlightSet={highlightSet}
                      studyWordSet={studyWordSet}
                      studyPhraseSet={studyPhraseSet}
                      emphasizedStudyWordSet={emphasizedStudyWordSet}
                      emphasizedStudyPhraseSet={emphasizedStudyPhraseSet}
                      wordbookPhraseSet={wordbookPhraseSet}
                      knownWords={knownWords}
                      showHighlights={showHighlights}
                      collocations={collocations}
                      interactiveLookupScope={interactiveLookupScope}
                      unclearInfo={unclearSentenceMap[globalIdx]}
                      compactSpacing={Boolean(block.list_kind)}
                      inlineSpans={getSentenceInlineSpans(block, sentIdx)}
                    />
                    {/[\s\u0085]$/u.test(sentence) ? null : " "}
                  </span>
                );
              },
            );

            if (block.list_kind) {
              const listLevel = Math.min(Math.max(block.list_level || 0, 0), 6);
              const marker =
                block.list_kind === "ordered"
                  ? `${block.list_index ?? 1}.`
                  : "\u2022";
              return (
                <div
                  key={`p-${blockIdx}`}
                  data-list-kind={block.list_kind}
                  data-list-level={listLevel}
                  className="mb-1 flex items-start"
                  style={{ paddingInlineStart: `${listLevel * 1.5}rem` }}
                >
                  <span
                    aria-hidden="true"
                    className="w-7 shrink-0 select-none text-text-secondary"
                  >
                    {marker}
                  </span>
                  <div className="min-w-0 flex-1" style={sourceStyle}>
                    {sentenceContent}
                    {mathImage}
                  </div>
                </div>
              );
            }

            const paragraphClassName =
              block.semantic_role === "blockquote"
                ? "mb-4 border-s-2 border-border text-text-secondary"
                : block.semantic_role === "table_cell" ||
                    block.semantic_role === "table_header"
                  ? "mb-2 border border-border/60 px-3 py-2"
                  : "mb-4";
            return (
              <div
                key={`p-${blockIdx}`}
                className={paragraphClassName}
                style={sourceStyle}
              >
                {sentenceContent}
                {mathImage}
              </div>
            );
          }

          case "subtitle":
            return (
              <div
                key={`sub-${blockIdx}`}
                className="text-lg italic text-text-secondary mb-4 font-serif"
                style={sourceStyle}
              >
                {block.text}
              </div>
            );

          default:
            return null;
        }
      });
    }

    // 2. 兼容旧 API (只有 sentences 数组)
    if (legacySentences && legacySentences.length > 0) {
      const visibleLegacySentences = legacySentences.slice(0, visibleCount);
      return (
        <div className="mb-4">
          {visibleLegacySentences.map((sentenceObj, sentIdx) => {
            const text =
              typeof sentenceObj === "string"
                ? sentenceObj
                : sentenceObj.text || "";
            const collocations = getCollocations?.(text) || EMPTY_COLLOCATIONS;
            return (
              <span key={`s-${sentIdx}`} data-sentence-idx={sentIdx}>
                <SentenceBlock
                  text={text}
                  highlightSet={highlightSet}
                  studyWordSet={studyWordSet}
                  studyPhraseSet={studyPhraseSet}
                  emphasizedStudyWordSet={emphasizedStudyWordSet}
                  emphasizedStudyPhraseSet={emphasizedStudyPhraseSet}
                  wordbookPhraseSet={wordbookPhraseSet}
                  knownWords={knownWords}
                  showHighlights={showHighlights}
                  collocations={collocations}
                  interactiveLookupScope={interactiveLookupScope}
                  unclearInfo={unclearSentenceMap[sentIdx]}
                />{" "}
              </span>
            );
          })}
        </div>
      );
    }

    return (
      <section
        role="status"
        className="rounded-xl border border-border bg-surface-card px-5 py-6 text-center not-prose"
      >
        <h2 className="text-base font-semibold text-text-primary">
          {t("content:generic.noReadableText")}
        </h2>
        <p className="mt-2 text-sm text-text-secondary">
          {t("content:generic.noReadableTextMessage")}
        </p>
      </section>
    );
  };

  return (
    <div
      ref={containerRef}
      dir="ltr"
      className="prose prose-invert prose-lg max-w-none font-serif md:text-xl leading-loose text-text-primary"
      style={{ contain: "content" }}
      onClick={handleClick}
    >
      {renderBlocks()}

      {/* 渐进加载 sentinel */}
      {visibleCount < totalContentCount && (
        <div
          ref={sentinelRef}
          className="flex justify-center py-4 text-text-muted"
        >
          <Loader2 className="w-5 h-5 animate-spin" />
          <span className="ms-2 text-xs font-mono">
            {t("content:generic.loadingMore")}
          </span>
        </div>
      )}
    </div>
  );
}

export default TextContentRenderer;
