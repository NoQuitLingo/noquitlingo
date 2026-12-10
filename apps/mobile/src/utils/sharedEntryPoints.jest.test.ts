import * as shared from "@lumoralingo/shared";
import { normalizeBackendOrigin } from "@lumoralingo/shared/accounts";
import { getActionFailureDiagnostics } from "@lumoralingo/shared/feedback";
import { parsePageBookmark } from "@lumoralingo/shared/page-progress";
import { wrapPdfReaderMessage } from "@lumoralingo/shared/pdf-reader";
import { createClientReadQueryClient } from "@lumoralingo/shared/client-cache/react-query";

test("focused shared entries retain the canonical cross-platform owners", () => {
  expect(normalizeBackendOrigin).toBe(shared.normalizeBackendOrigin);
  expect(getActionFailureDiagnostics).toBe(shared.getActionFailureDiagnostics);
  expect(parsePageBookmark).toBe(shared.parsePageBookmark);
  expect(wrapPdfReaderMessage).toBe(shared.wrapPdfReaderMessage);
  expect(createClientReadQueryClient).toBe(shared.createClientReadQueryClient);
});
