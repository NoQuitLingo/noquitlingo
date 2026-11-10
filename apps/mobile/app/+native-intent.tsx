import { getNativeLookupRequestId } from "../modules/standalone-lookup";

// Resolve cold ACTION_MAIN before auth/index routing. The only URL value is an
// opaque in-process nonce, never selected text; warm delivery uses native events.
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}) {
  const id = initial ? getNativeLookupRequestId() : null;
  return id ? `/dictionary?externalLookupId=${id}` : path;
}
