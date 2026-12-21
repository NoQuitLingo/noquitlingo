import {
  ApiError,
  apiErrorFromResponse,
  authFetch,
  authService,
  AuthRuntimeChangedError,
  type FetchImplementation,
} from "../auth";
import { runWithRequestDeadline } from "../requestDeadline";
import type { components } from "../schema";
import type { ClientCapabilities } from "./clientPolicy";

export type FeedbackCapability = NonNullable<
  ClientCapabilities["features"]["feedback"]
>;
export type FeedbackReceipt = components["schemas"]["FeedbackReceipt"];
export const FEEDBACK_LIMITS = {
  message: 5000,
  screenshots: 3,
  imageBytes: 5 * 1024 * 1024,
} as const;

const imageTypes = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
} as const;
const imageMimeTypes = [...new Set<string>(Object.values(imageTypes))];

export const FEEDBACK_IMAGE_ACCEPT = [
  ...imageMimeTypes,
  ...Object.keys(imageTypes).map((extension) => `.${extension}`),
].join(",");

// Selection metadata is only a hint. The backend must still validate the bytes.
export function feedbackImageMimeType(
  mimeType?: string | null,
  filename?: string | null,
): string | undefined {
  const type = mimeType?.trim().toLowerCase();
  if (type && type !== "application/octet-stream") {
    return imageMimeTypes.includes(type) ? type : undefined;
  }
  const extension = filename?.match(
    /\.(png|jpe?g|webp|heic|heif)(?:[?#]|$)/i,
  )?.[1];
  return extension
    ? imageTypes[extension.toLowerCase() as keyof typeof imageTypes]
    : undefined;
}

export function isFeedbackImageError(error: unknown): boolean {
  return error instanceof ApiError && error.code === "feedback.image.invalid";
}

async function submit(
  form: FormData,
  id: string,
  options: {
    signal?: AbortSignal;
    isCurrent?: () => boolean;
    fetchImplementation?: FetchImplementation;
  } = {},
): Promise<FeedbackReceipt> {
  const current = authService.captureRuntimeGuard();
  return runWithRequestDeadline(
    async (signal) => {
      const response = await authFetch(
        "/api/feedback",
        {
          method: "POST",
          body: form,
          signal,
          isCurrent: options.isCurrent,
          cache: "no-store",
          headers: { "Idempotency-Key": id, Accept: "application/json" },
          mutationNotification: "none",
        },
        options.fetchImplementation,
      );
      if (!current()) throw new AuthRuntimeChangedError();
      if (!response.ok)
        throw await apiErrorFromResponse(
          response,
          "Feedback could not be sent.",
        );
      const payload: unknown = await response.json();
      if (!current()) throw new AuthRuntimeChangedError();
      if (
        !payload ||
        typeof payload !== "object" ||
        !("received" in payload) ||
        payload.received !== true ||
        !("id" in payload) ||
        typeof payload.id !== "string" ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(payload.id)
      ) {
        throw new Error("Invalid feedback receipt");
      }
      return payload as FeedbackReceipt;
    },
    90_000,
    options.signal,
  );
}
export const feedbackApi = {
  submit,
};
