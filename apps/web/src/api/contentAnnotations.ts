import {
  createLocalPdfAnnotationsPort,
  getLocalDataRuntime,
  newPdfAnnotationClientId,
  type PdfAnnotation,
  type PdfAnnotationCursor,
  type PdfAnnotationId,
  type PdfAnnotationInput,
  type PdfAnnotationsPort,
} from "@noquitlingo/shared/pdf-annotations";
import { authService } from "@noquitlingo/api";
import {
  getNativePdfSession,
  isNativePdfSessionActive,
} from "../lib/nativePdfSession";
import { createNativePdfAnnotationsPort } from "../lib/nativePdfAnnotations";

export type ContentAnnotationColor = PdfAnnotationInput["color"];
export type ContentAnnotationRect = PdfAnnotationInput["rects"][number];
export type ContentAnnotationQuadPoint = NonNullable<
  PdfAnnotationInput["pdf_quad_points"]
>[number];
export type ContentAnnotationSelector = NonNullable<
  PdfAnnotationInput["selector"]
>;
export type ContentAnnotationCoordinateSpace = NonNullable<
  PdfAnnotationInput["coordinate_space"]
>;
export type ContentAnnotationPageBox = NonNullable<
  PdfAnnotationInput["page_box"]
>;
export type ContentAnnotationPageRotation = NonNullable<
  PdfAnnotationInput["page_rotation"]
>;
export type ContentAnnotation = Omit<PdfAnnotation, "status"> & {
  status?: PdfAnnotation["status"];
};
export type CreateContentAnnotationPayload = PdfAnnotationInput;
export type { PdfAnnotationId };
export { newPdfAnnotationClientId };
export interface ContentAnnotationListResponse {
  items: ContentAnnotation[];
  complete?: boolean;
  issue?: "conflict" | "restricted";
}

let nativePort: (PdfAnnotationsPort & { dispose(): void }) | undefined;
async function port(): Promise<PdfAnnotationsPort> {
  const session = getNativePdfSession();
  if (session) {
    if (!isNativePdfSessionActive())
      throw new Error("PDF annotation session retired");
    nativePort ??= createNativePdfAnnotationsPort(session);
    return nativePort;
  }
  // Browser and Desktop use their selected business store. There is no HTTP
  // mutation fallback when required persistence is missing.
  const runtime = getLocalDataRuntime(),
    current = authService.captureLocalAdmissionGuard();
  if (runtime) await runtime.context();
  if (!current())
    throw Object.assign(new Error("retired"), { code: "retired" });
  return createLocalPdfAnnotationsPort(runtime);
}
export async function getContentAnnotations(
  sourceType: "pdf",
  sourceId: string,
  documentRevision?: string | null,
  options: {
    signal?: AbortSignal;
    localOnly?: boolean;
    refresh?: boolean;
  } = {},
): Promise<ContentAnnotationListResponse> {
  if (sourceType !== "pdf" || !documentRevision)
    throw new Error("PDF annotation revision required");
  const owner = await port(),
    items: ContentAnnotation[] = [],
    cursors = new Set<string>();
  let after: PdfAnnotationCursor | undefined,
    complete = false;
  let issue: ContentAnnotationListResponse["issue"];
  do {
    if (options.signal?.aborted)
      throw new Error("PDF annotation read cancelled");
    const page = await owner.list(sourceId, documentRevision, {
      ...options,
      after,
      refresh: !after && options.refresh,
    });
    items.push(...page.items);
    complete = page.complete;
    issue = page.issue ?? issue;
    after = page.next ?? undefined;
    if (after) {
      const identity = JSON.stringify(after);
      if (cursors.has(identity))
        throw new Error("Invalid PDF annotation cursor");
      cursors.add(identity);
    }
  } while (after);
  return { items, complete: complete && !issue, ...(issue ? { issue } : {}) };
}
export function subscribeContentAnnotations(
  sourceId: string,
  revision: string,
  listener: () => void,
): () => void {
  let alive = true,
    unsubscribe: (() => void) | undefined;
  void port()
    .then((owner) => {
      if (alive) unsubscribe = owner.subscribe(sourceId, revision, listener);
    })
    .catch(() => {
      /* The independently observed read owns failure feedback. */
    });
  return () => {
    alive = false;
    unsubscribe?.();
  };
}
export async function createContentAnnotation(
  payload: CreateContentAnnotationPayload,
  clientId = newPdfAnnotationClientId(),
): Promise<ContentAnnotation> {
  return (await port()).create(clientId, payload);
}
export async function deleteContentAnnotation(
  annotationId: PdfAnnotationId,
  documentRevision: string,
  sourceId: string,
): Promise<{ status: string }> {
  await (await port()).remove(sourceId, documentRevision, annotationId);
  return { status: "ok" };
}
