import { describe, expect, it } from "vitest";
import {
  parsePdfReaderSession,
  isPdfReaderSessionAdmitted,
  pdfReaderSessionDeadline,
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "./pdfReaderSession";

const session: PdfReaderSession = {
  version: 1,
  id: "one-native-lifetime-0001",
  sourceId: "pdf:book:0",
  scope: '["https://api.test/deployment","account-a"]',
  baseUrl: "https://api.test/deployment",
  displayUntil: 2_000_000_000_000,
};

describe("native PDF session boundary", () => {
  it("projects only the exact backend, account and document identity", () => {
    expect(
      parsePdfReaderSession(
        { ...session, accessToken: "secret", arbitrary: {} },
        session.sourceId,
      ),
    ).toEqual(session);
    expect(
      Object.isFrozen(parsePdfReaderSession(session, session.sourceId)),
    ).toBe(true);
    for (const value of [
      { ...session, baseUrl: "https://other.test" },
      {
        ...session,
        scope: '["https://api.test/deployment","account-a","secret"]',
      },
      { ...session, baseUrl: "https://api.test/deployment?token=secret" },
      { ...session, id: "short" },
      { ...session, displayUntil: Infinity },
      { ...session, sourceId: "pdf:other:0" },
    ])
      expect(parsePdfReaderSession(value, session.sourceId)).toBeNull();
  });
  it("admits only the explicit retained shape without inventing an expiry", () => {
    const retained = {
      ...session,
      version: 2,
      displayUntil: null,
      admission: "retained-local",
    };
    const parsed = parsePdfReaderSession(retained, session.sourceId)!;
    expect(parsed).toEqual(retained);
    expect(pdfReaderSessionDeadline(parsed)).toBeNull();
    expect(isPdfReaderSessionAdmitted(parsed, 4_000_000_000_000)).toBe(true);
    expect(isPdfReaderSessionAdmitted(session, session.displayUntil)).toBe(
      false,
    );
    for (const input of [
      { ...retained, admission: undefined },
      { ...retained, admission: "online" },
      { ...retained, displayUntil: session.displayUntil },
      { ...retained, version: 3 },
      { ...session, displayUntil: null },
      { ...session, admission: "retained-local" },
      { ...retained, scope: '["https://other.test","account-a"]' },
    ])
      expect(parsePdfReaderSession(input, session.sourceId)).toBeNull();
    expect(
      unwrapPdfReaderMessage(wrapPdfReaderMessage(parsed, { type: "RETIRE" }), {
        ...parsed,
        id: "later-native-lifetime-0002",
      }),
    ).toBeNull();
  });
  it("rejects unscoped, cross-account, cross-document and old A -> B -> A messages", () => {
    const message = { type: "HIGHLIGHT_DELETED", annotationId: 4 };
    const packet = wrapPdfReaderMessage(session, message);
    expect(unwrapPdfReaderMessage(packet, session)).toEqual(message);
    expect(unwrapPdfReaderMessage(JSON.stringify(message), session)).toBeNull();
    for (const next of [
      { ...session, id: "new-native-lifetime-0002" },
      { ...session, scope: "other" },
      { ...session, sourceId: "pdf:other:0" },
    ]) {
      expect(unwrapPdfReaderMessage(packet, next)).toBeNull();
    }
    expect(unwrapPdfReaderMessage("invalid json", session)).toBeNull();
  });
});
