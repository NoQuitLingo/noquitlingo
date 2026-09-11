import { describe, expect, it } from "vitest";
import { message } from "@lumoralingo/i18n";
import { getVisualReaderNotice } from "./visualReaderNotice";

describe.each(["pdf", "comic"] as const)("%s reader notices", (sourceType) => {
  it("keeps usable content silent regardless of where it was loaded", () => {
    expect(getVisualReaderNotice({ sourceType, resumeReady: true })).toBeNull();
  });

  it("explains pending progress without offering a retry before anything fails", () => {
    expect(getVisualReaderNotice({ sourceType, resumeReady: false })).toEqual({
      message: message(`content:${sourceType}.resumePendingPreview`),
      retryable: false,
    });
  });

  it.each(["progressFailed", "refreshFailed"] as const)(
    "keeps the progress restriction actionable after %s",
    (failure) => {
      expect(
        getVisualReaderNotice({
          sourceType,
          resumeReady: false,
          [failure]: true,
        }),
      ).toEqual({
        message: message(`content:${sourceType}.resumePendingPreview`),
        retryable: true,
      });
    },
  );

  it("distinguishes a retained-document refresh failure from inability to read", () => {
    expect(
      getVisualReaderNotice({
        sourceType,
        resumeReady: true,
        refreshFailed: true,
      }),
    ).toEqual({
      message: message(`content:${sourceType}.refreshFailed`),
      retryable: true,
    });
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
