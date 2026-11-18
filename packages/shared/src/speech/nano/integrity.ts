import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { NANO_ARTIFACTS, type NanoArtifactId } from "./catalog";

type Integrity = { readonly bytes: number; readonly sha256: string };
const metadata = (id: NanoArtifactId | Integrity): Integrity =>
  typeof id === "string" ? NANO_ARTIFACTS[id] : id;
const invalid = () => new Error("Local speech asset verification failed");

export function verifyNanoArtifact(
  id: NanoArtifactId | Integrity,
  bytes: Uint8Array,
): void {
  const expected = metadata(id);
  if (
    bytes.byteLength !== expected.bytes ||
    bytesToHex(sha256(bytes)) !== expected.sha256
  )
    throw invalid();
}

/** Yield between hash blocks so native asset preparation does not monopolize JS. */
export async function verifyNanoArtifactAsync(
  id: NanoArtifactId | Integrity,
  bytes: Uint8Array,
): Promise<void> {
  const expected = metadata(id);
  if (bytes.byteLength !== expected.bytes) throw invalid();
  const hash = sha256.create();
  for (let offset = 0; offset < bytes.length; offset += 1_048_576) {
    hash.update(bytes.subarray(offset, offset + 1_048_576));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  if (bytesToHex(hash.digest()) !== expected.sha256) throw invalid();
}
