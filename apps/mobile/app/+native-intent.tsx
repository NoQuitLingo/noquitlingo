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
  // The active system-browser session consumes this callback directly. Expo
  // Router must not navigate away from the owner of the verifier (Add Account
  // and Settings use it too). Never route malformed or desktop returns either.
  // A cold return cannot resume an in-memory attempt.
  if (
    /^lumoralingo(?:-[a-z0-9]{1,32})?:\/+auth\/+(?:provider-return|complete)/i.test(
      path,
    )
  )
    return initial ? "/auth/login" : null;
  const id = initial ? getNativeLookupRequestId() : null;
  return id ? `/dictionary?externalLookupId=${id}` : path;
}
