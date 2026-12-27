import * as shared from "@noquitlingo/shared";
import { normalizeBackendOrigin } from "@noquitlingo/shared/accounts";
import { getActionFailureDiagnostics } from "@noquitlingo/shared/feedback";
import { parsePageBookmark } from "@noquitlingo/shared/page-progress";
import { wrapPdfReaderMessage } from "@noquitlingo/shared/pdf-reader";
import { createClientReadQueryClient } from "@noquitlingo/shared/client-cache/react-query";

test("focused shared entries retain the canonical cross-platform owners", () => {
  expect(normalizeBackendOrigin).toBe(shared.normalizeBackendOrigin);
  expect(getActionFailureDiagnostics).toBe(shared.getActionFailureDiagnostics);
  expect(parsePageBookmark).toBe(shared.parsePageBookmark);
  expect(wrapPdfReaderMessage).toBe(shared.wrapPdfReaderMessage);
  expect(createClientReadQueryClient).toBe(shared.createClientReadQueryClient);
});
