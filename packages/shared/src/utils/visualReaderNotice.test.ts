import { describe, expect, it } from "vitest";
import { message } from "@lumoralingo/i18n";
import { getVisualReaderNotice } from "./visualReaderNotice";

describe.each(["pdf", "comic"] as const)("%s reader notices", (sourceType) => {
  it("keeps usable content silent regardless of where it was loaded", () => {
    expect(getVisualReaderNotice({ sourceType, resumeReady: true })).toBeNull();
  });

  it("keeps pending remote progress silent", () => {
    expect(
      getVisualReaderNotice({ sourceType, resumeReady: false }),
    ).toBeNull();
  });

  it.each(["progressFailed", "refreshFailed"] as const)(
    "keeps transient remote %s silent",
    (failure) => {
      expect(
        getVisualReaderNotice({
          sourceType,
          resumeReady: false,
          [failure]: true,
        }),
      ).toBeNull();
    },
  );

  it("makes local persistence failure actionable", () => {
    expect(
      getVisualReaderNotice({
        sourceType,
        resumeReady: true,
        localSaveFailed: true,
      }),
    ).toEqual({
      message: message("content:pageProgress.localSaveFailed"),
      retryable: true,
    });
  });

  it("keeps retained-document background refresh failures silent", () => {
    expect(
      getVisualReaderNotice({
        sourceType,
        resumeReady: true,
        refreshFailed: true,
      }),
    ).toBeNull();
  });

  it.each([false, true])(
    "prioritizes a changed document over resume/refresh state (resume %s)",
    (resumeReady) => {
      expect(
        getVisualReaderNotice({
          sourceType,
          resumeReady,
          revisionChanged: true,
          refreshFailed: true,
          progressFailed: true,
        }),
      ).toEqual({
        message: message(
          sourceType === "pdf"
            ? "content:pdf.progressRevisionChanged"
            : "content:comic.documentChanged",
        ),
        retryable: true,
      });
    },
  );
});
