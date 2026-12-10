import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { visualActivity } from "@lumoralingo/shared/current-activity";

import { useI18n } from "@lumoralingo/i18n/react";
import { message, type MessageDescriptor } from "@lumoralingo/i18n";
import {
  usePdfAnnotationState,
  annotationFailureMessage,
} from "./usePdfAnnotationState";
import {
  newPdfAnnotationClientId,
  type PdfAnnotationId,
  type ContentAnnotationColor,
} from "../../api/contentAnnotations";
import type {
  PdfSavedHighlight,
  PdfSavedHighlightClick,
  PdfTextSelection,
} from "./PdfJsPage";

type UsePdfAnnotationsOptions = {
  sourceId: string | null;
  documentRevision?: string | null;
  pageIndex: number;
  pageWidth: number | null | undefined;
  pageHeight: number | null | undefined;
  zoom: number;
};

type AnnotationWriteIntent = {
  create?: { selection: PdfTextSelection; color: ContentAnnotationColor };
  fallback: MessageDescriptor;
  run(isCurrent: () => boolean): Promise<void>;
};

type AnnotationFailure = {
  message: MessageDescriptor;
  kind: "selection" | "write";
  retry?: () => Promise<void>;
};

const rectsOverlap = (
  a: { left: number; top: number; width: number; height: number },
  b: { left: number; top: number; width: number; height: number },
) =>
  a.left < b.left + b.width &&
  a.left + a.width > b.left &&
  a.top < b.top + b.height &&
  a.top + a.height > b.top;

export const usePdfAnnotations = ({
  sourceId,
  documentRevision,
  pageIndex,
  pageWidth,
  pageHeight,
  zoom,
}: UsePdfAnnotationsOptions) => {
  const resourceKey = sourceId
    ? `${sourceId}@${documentRevision || "unversioned"}`
    : null;
  const annotationModel = usePdfAnnotationState(sourceId, documentRevision);
  const annotations = annotationModel.data.items;
  const admission = annotationModel.data.admission;
  const { formatMessage } = useI18n();
  const [textSelection, setTextSelection] = useState<PdfTextSelection | null>(
    null,
  );
  const [highlightSelection, setHighlightSelection] =
    useState<PdfSavedHighlightClick | null>(null);
  const [failure, setFailure] = useState<AnnotationFailure | null>(null);
  const [pendingDeleteHighlightId, setPendingDeleteHighlightId] =
    useState<PdfAnnotationId | null>(null);
  const activeWrite = useRef<AnnotationWriteIntent | null>(null);
  const writing = useRef(false);

  const retireWrite = useCallback(() => {
    activeWrite.current = null;
    setFailure(null);
  }, []);

  const clearSelection = useCallback(() => {
    retireWrite();
    setTextSelection(null);
    setHighlightSelection(null);
    window.getSelection()?.removeAllRanges();
  }, [retireWrite]);

  const selectText = useCallback(
    (selection: PdfTextSelection) => {
      retireWrite();
      setTextSelection(selection);
      setHighlightSelection(null);
    },
    [retireWrite],
  );

  const selectHighlight = useCallback(
    (selection: PdfSavedHighlightClick) => {
      retireWrite();
      setTextSelection(null);
      setHighlightSelection(selection);
      window.getSelection()?.removeAllRanges();
    },
    [retireWrite],
  );

  useLayoutEffect(() => {
    setPendingDeleteHighlightId(null);
  }, [admission, resourceKey]);

  useLayoutEffect(() => {
    clearSelection();
    return () => {
      activeWrite.current = null;
    };
  }, [admission, clearSelection, pageIndex, resourceKey, zoom]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") clearSelection();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [clearSelection]);

  useEffect(() => {
    if (!textSelection && !highlightSelection) return;
    const handleMouseDown = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest(
          "[data-pdf-selection-menu], [data-toast-placement]",
        )
      ) {
        return;
      }
      clearSelection();
    };
    window.addEventListener("mousedown", handleMouseDown);
    return () => window.removeEventListener("mousedown", handleMouseDown);
  }, [clearSelection, highlightSelection, textSelection]);

  const savedHighlights = useMemo<PdfSavedHighlight[]>(
    () =>
      annotations
        .filter((annotation) => annotation.annotation_type === "highlight")
        .map((annotation) => ({
          id: annotation.id,
          status: annotation.status ?? "saved",
          text: annotation.text,
          color: annotation.color,
          pageIndex: annotation.page_index,
          rects: annotation.rects,
          coordinateSpace: annotation.coordinate_space,
          pageBox: annotation.page_box,
          pageX: annotation.page_x,
          pageY: annotation.page_y,
          pageWidth: annotation.page_width,
          pageHeight: annotation.page_height,
          pageUserUnit: annotation.page_user_unit,
          pageRotation: annotation.page_rotation,
          pdfQuadPoints: annotation.pdf_quad_points,
        })),
    [annotations],
  );

  const savedHighlightsByPage = useMemo(() => {
    const groups = new Map<number, PdfSavedHighlight[]>();
    savedHighlights.forEach((highlight) => {
      const pageHighlights = groups.get(highlight.pageIndex) ?? [];
      pageHighlights.push(highlight);
      groups.set(highlight.pageIndex, pageHighlights);
    });
    return Array.from(groups.entries()).sort(([a], [b]) => a - b);
  }, [savedHighlights]);

  const normalizeSelectionRects = useCallback(
    (selection: PdfTextSelection) => {
      const renderedWidth = Math.max(
        1,
        selection.viewportWidth || (pageWidth || 1) * zoom,
      );
      const renderedHeight = Math.max(
        1,
        selection.viewportHeight || (pageHeight || 1) * zoom,
      );
      return selection.rects.map((rect) => ({
        left: rect.left / renderedWidth,
        top: rect.top / renderedHeight,
        width: rect.width / renderedWidth,
        height: rect.height / renderedHeight,
      }));
    },
    [pageHeight, pageWidth, zoom],
  );

  const overlappingHighlightIds = useMemo(() => {
    if (highlightSelection) return [highlightSelection.highlightId];
    if (!textSelection) return [];
    const normalizedRects = normalizeSelectionRects(textSelection);
    return annotations
      .filter(
        (annotation) =>
          annotation.annotation_type === "highlight" &&
          annotation.page_index === textSelection.pageIndex &&
          annotation.rects.some((annotationRect) =>
            normalizedRects.some((selectionRect) =>
              rectsOverlap(selectionRect, annotationRect),
            ),
          ),
      )
      .map((annotation) => annotation.id);
  }, [annotations, highlightSelection, normalizeSelectionRects, textSelection]);

  const copySelection = useCallback(async () => {
    if (!textSelection) return;
    try {
      await navigator.clipboard.writeText(textSelection.text);
      clearSelection();
    } catch {
      setFailure({
        kind: "selection",
        message: message("content:pdf.copyFailed"),
      });
    }
  }, [clearSelection, textSelection]);

  const runWrite = useCallback(
    async function run(intent: AnnotationWriteIntent) {
      const isCurrent = () => activeWrite.current === intent;
      if (!isCurrent() || writing.current) return;
      writing.current = true;
      try {
        await intent.run(isCurrent);
        if (isCurrent()) retireWrite();
      } catch (error) {
        if (!isCurrent()) return;
        const code = (error as { code?: unknown } | null)?.code;
        if (code === "conflict" || code === "restricted") {
          // The read model owns persistent document restrictions and recovery.
          retireWrite();
          return;
        }
        setFailure({
          kind: "write",
          message: annotationFailureMessage(error, intent.fallback),
          retry:
            code !== "capacity" && code !== "invalid-data"
              ? () => run(intent)
              : undefined,
        });
      } finally {
        writing.current = false;
      }
    },
    [retireWrite],
  );

  const beginWrite = useCallback(
    async (intent: AnnotationWriteIntent) => {
      if (writing.current) return;
      activeWrite.current = intent;
      setFailure(null);
      await runWrite(intent);
    },
    [runWrite],
  );

  const createHighlight = useCallback(
    async (color: ContentAnnotationColor) => {
      if (!sourceId || !documentRevision || !textSelection || writing.current)
        return;
      const previous = activeWrite.current;
      if (
        previous?.create?.selection === textSelection &&
        previous.create.color === color
      ) {
        await runWrite(previous);
        return;
      }
      const clientId = newPdfAnnotationClientId();
      const hasNativeGeometry = Boolean(textSelection.pdfQuadPoints?.length);
      await beginWrite({
        create: { selection: textSelection, color },
        fallback: message("content:pdf.highlightSaveFailed"),
        async run(isCurrent) {
          const created = await annotationModel.actions.create(
            {
              source_type: "pdf",
              source_id: sourceId,
              annotation_type: "highlight",
              document_revision: documentRevision,
              page_index: textSelection.pageIndex,
              text: textSelection.text,
              rects: normalizeSelectionRects(textSelection),
              color,
              coordinate_space: hasNativeGeometry
                ? "pdf_user_space_v1"
                : "page_normalized_top_left_v1",
              page_box: textSelection.pageBox ?? "cropBox",
              page_x: textSelection.pageX ?? null,
              page_y: textSelection.pageY ?? null,
              page_width: textSelection.pageWidth ?? pageWidth ?? null,
              page_height: textSelection.pageHeight ?? pageHeight ?? null,
              page_user_unit: textSelection.pageUserUnit ?? null,
              page_rotation: textSelection.pageRotation ?? 0,
              pdf_quad_points: textSelection.pdfQuadPoints ?? null,
              selector: {
                kind: "pdf-text-range",
                exact: textSelection.selector?.exact ?? textSelection.text,
                prefix: textSelection.selector?.prefix ?? null,
                suffix: textSelection.selector?.suffix ?? null,
                page_text_hash: textSelection.selector?.pageTextHash ?? null,
                start_offset: textSelection.selector?.startOffset ?? null,
                end_offset: textSelection.selector?.endOffset ?? null,
              },
            },
            clientId,
          );
          if (!created || !isCurrent()) return;
          visualActivity.pdfHighlightCreated({
            sourceId: "web:pdf-annotations",
            resource: { type: "pdf", id: sourceId },
            annotationId: created.id,
            pageIndex: created.page_index,
            color: created.color,
            text: created.text,
          });
          if (isCurrent()) clearSelection();
        },
      });
    },
    [
      annotationModel.actions.create,
      beginWrite,
      clearSelection,
      documentRevision,
      normalizeSelectionRects,
      pageHeight,
      pageWidth,
      runWrite,
      sourceId,
      textSelection,
    ],
  );

  const removeSavedHighlights = useCallback(
    async (ids: PdfAnnotationId[], clearAfter: boolean) => {
      if (ids.length === 0 || !documentRevision || !sourceId || writing.current)
        return;
      setPendingDeleteHighlightId(null);
      let next = 0;
      await beginWrite({
        fallback: message("content:pdf.highlightRemoveFailed"),
        async run(isCurrent) {
          // If one of several removals fails, resume at that exact highlight.
          for (; next < ids.length && isCurrent(); next++) {
            const annotationId = ids[next];
            if (
              !(await annotationModel.actions.remove(annotationId)) ||
              !isCurrent()
            )
              return;
            visualActivity.pdfHighlightRemoved({
              sourceId: "web:pdf-annotations",
              resource: { type: "pdf", id: sourceId },
              annotationId,
              pageIndex: annotations.find((item) => item.id === annotationId)
                ?.page_index,
            });
          }
          if (clearAfter && isCurrent()) clearSelection();
        },
      });
    },
    [
      annotationModel.actions.remove,
      annotations,
      beginWrite,
      clearSelection,
      documentRevision,
      sourceId,
    ],
  );

  const removeHighlights = () =>
    removeSavedHighlights(overlappingHighlightIds, true);
  const deleteHighlight = async (annotationId: PdfAnnotationId) => {
    if (annotations.some((item) => item.id === annotationId))
      await removeSavedHighlights(
        [annotationId],
        highlightSelection?.highlightId === annotationId,
      );
  };

  const setPendingDeleteHighlight = (annotationId: PdfAnnotationId | null) => {
    retireWrite();
    setPendingDeleteHighlightId(annotationId);
  };

  const selectionMenuAnchor =
    textSelection?.menuAnchor ?? highlightSelection?.menuAnchor ?? null;

  return {
    data: {
      textSelection,
      highlightSelection,
      selectionError: failure ? formatMessage(failure.message) : null,
      writeFailure: failure?.kind === "write" ? failure : null,
      annotationReadError: annotationModel.data.error,
      annotationIssue: annotationModel.data.issue,
      pendingDeleteHighlightId,
      savedHighlights,
      savedHighlightsByPage,
      overlappingHighlightIds,
      selectionMenuAnchor,
    },
    actions: {
      refreshAnnotations: annotationModel.actions.refresh,
      clearSelection,
      selectText,
      selectHighlight,
      copySelection,
      createHighlight,
      removeHighlights,
      deleteHighlight,
      setPendingDeleteHighlight,
    },
  };
};
