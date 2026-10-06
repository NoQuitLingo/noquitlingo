import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  const resourceKeyRef = useRef<string | null>(resourceKey);
  const annotationModel = usePdfAnnotationState(sourceId, documentRevision);
  const annotations = annotationModel.data.items;
  const admission = annotationModel.data.admission;
  const { formatMessage } = useI18n();
  const [textSelection, setTextSelection] = useState<PdfTextSelection | null>(
    null,
  );
  const [highlightSelection, setHighlightSelection] =
    useState<PdfSavedHighlightClick | null>(null);
  const [selectionError, setSelectionError] =
    useState<MessageDescriptor | null>(null);
  const [pendingDeleteHighlightId, setPendingDeleteHighlightId] =
    useState<PdfAnnotationId | null>(null);
  const creatingRef = useRef(false);
  const createIntentRef = useRef<{
    selection: PdfTextSelection;
    color: ContentAnnotationColor;
    key: string | null;
    id: string;
  } | null>(null);

  const clearSelection = useCallback(() => {
    setTextSelection(null);
    setHighlightSelection(null);
    setSelectionError(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  const selectText = useCallback((selection: PdfTextSelection) => {
    setTextSelection(selection);
    setHighlightSelection(null);
    setSelectionError(null);
  }, []);

  const selectHighlight = useCallback((selection: PdfSavedHighlightClick) => {
    setTextSelection(null);
    setHighlightSelection(selection);
    setSelectionError(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  useEffect(() => {
    resourceKeyRef.current = resourceKey;
    setPendingDeleteHighlightId(null);
    setTextSelection(null);
    setHighlightSelection(null);
    setSelectionError(null);
    createIntentRef.current = null;
  }, [admission, resourceKey]);

  useEffect(() => {
    clearSelection();
  }, [clearSelection, pageIndex, resourceKey, zoom]);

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
        event.target.closest("[data-pdf-selection-menu]")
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
      setSelectionError(message("content:pdf.copyFailed"));
    }
  }, [clearSelection, textSelection]);

  const createHighlight = useCallback(
    async (color: ContentAnnotationColor) => {
      if (
        !sourceId ||
        !documentRevision ||
        !textSelection ||
        creatingRef.current
      )
        return;
      const createResourceKey = resourceKey;
      const hasNativeGeometry = Boolean(textSelection.pdfQuadPoints?.length);
      if (
        createIntentRef.current?.selection !== textSelection ||
        createIntentRef.current.color !== color ||
        createIntentRef.current.key !== resourceKey
      ) {
        createIntentRef.current = {
          selection: textSelection,
          color,
          key: resourceKey,
          id: newPdfAnnotationClientId(),
        };
      }
      const clientId = createIntentRef.current.id;
      creatingRef.current = true;
      try {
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
        if (!created || createResourceKey !== resourceKeyRef.current) return;
        visualActivity.pdfHighlightCreated({
          sourceId: "web:pdf-annotations",
          resource: { type: "pdf", id: sourceId },
          annotationId: created.id,
          pageIndex: created.page_index,
          color: created.color,
          text: created.text,
        });
        if (createResourceKey !== resourceKeyRef.current) return;
        createIntentRef.current = null;
        clearSelection();
      } catch (error) {
        if (createResourceKey === resourceKeyRef.current) {
          setSelectionError(
            annotationFailureMessage(
              error,
              message("content:pdf.highlightSaveFailed"),
            ),
          );
        }
      } finally {
        creatingRef.current = false;
      }
    },
    [
      annotationModel.actions.create,
      clearSelection,
      documentRevision,
      normalizeSelectionRects,
      pageHeight,
      pageWidth,
      resourceKey,
      sourceId,
      textSelection,
    ],
  );

  const removeHighlights = useCallback(async () => {
    if (overlappingHighlightIds.length === 0 || !documentRevision || !sourceId)
      return;
    const ids = overlappingHighlightIds;
    const previous = annotations;
    const deleteSourceId = sourceId;
    const deleteResourceKey = resourceKey;
    try {
      for (const id of ids) {
        if (!(await annotationModel.actions.remove(id))) return;
        if (deleteResourceKey !== resourceKeyRef.current) return;
      }
      if (deleteSourceId) {
        for (const annotationId of ids) {
          const annotation = previous.find((item) => item.id === annotationId);
          visualActivity.pdfHighlightRemoved({
            sourceId: "web:pdf-annotations",
            resource: { type: "pdf", id: deleteSourceId },
            annotationId,
            pageIndex: annotation?.page_index,
          });
        }
      }
      if (deleteResourceKey === resourceKeyRef.current) clearSelection();
    } catch (error) {
      if (deleteResourceKey !== resourceKeyRef.current) return;
      setSelectionError(
        annotationFailureMessage(
          error,
          message("content:pdf.highlightRemoveFailed"),
        ),
      );
    }
  }, [
    annotationModel.actions.remove,
    annotations,
    clearSelection,
    documentRevision,
    overlappingHighlightIds,
    resourceKey,
    sourceId,
  ]);

  const deleteHighlight = useCallback(
    async (annotationId: PdfAnnotationId) => {
      const deletedAnnotation = annotations.find(
        (item) => item.id === annotationId,
      );
      if (!deletedAnnotation || !documentRevision || !sourceId) return;
      const deleteSourceId = sourceId;
      const deleteResourceKey = resourceKey;
      try {
        if (!(await annotationModel.actions.remove(annotationId))) return;
        if (deleteResourceKey !== resourceKeyRef.current) return;
        if (deleteSourceId) {
          visualActivity.pdfHighlightRemoved({
            sourceId: "web:pdf-annotations",
            resource: { type: "pdf", id: deleteSourceId },
            annotationId,
            pageIndex: deletedAnnotation.page_index,
          });
        }
        if (deleteResourceKey !== resourceKeyRef.current) return;
        setPendingDeleteHighlightId((current) =>
          current === annotationId ? null : current,
        );
        if (highlightSelection?.highlightId === annotationId) clearSelection();
      } catch (error) {
        if (deleteResourceKey !== resourceKeyRef.current) return;
        setPendingDeleteHighlightId((current) =>
          current === annotationId ? null : current,
        );
        setSelectionError(
          annotationFailureMessage(
            error,
            message("content:pdf.highlightRemoveFailed"),
          ),
        );
      }
    },
    [
      annotationModel.actions.remove,
      annotations,
      clearSelection,
      documentRevision,
      highlightSelection?.highlightId,
      resourceKey,
      sourceId,
    ],
  );

  const setPendingDeleteHighlight = useCallback(
    (annotationId: PdfAnnotationId | null) =>
      setPendingDeleteHighlightId(annotationId),
    [],
  );

  const selectionMenuAnchor =
    textSelection?.menuAnchor ?? highlightSelection?.menuAnchor ?? null;

  return {
    data: {
      textSelection,
      highlightSelection,
      selectionError: selectionError ? formatMessage(selectionError) : null,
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
