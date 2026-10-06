import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { newReadingProgressWriteId } from "../utils/readingProgressOutbox";

/** Bounded identity for explicitly projected inputs. Never persist credentials
 * or transport URLs by hashing them; projection is still the domain's job. */
export function localInputDigest(value: unknown): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(value))));
}

/** UUIDv8 for typed evidence and predecessor references. The existing scoped
 * journal supplies a process-unique counter identity; hashing gives it the same
 * UUID wire form on native and browser runtimes without a Web Crypto dependency.
 * Create once at local commit; retries must reuse the persisted identity. */
export function newLocalEvidenceId(): string {
  const hex = localInputDigest([
    "learning-evidence-v1",
    newReadingProgressWriteId(),
  ]);
  const variant = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
