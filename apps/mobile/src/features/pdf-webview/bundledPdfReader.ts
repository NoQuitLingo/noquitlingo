import { Asset } from "expo-asset";
import { CryptoDigestAlgorithm, digest } from "expo-crypto";
import { File, Paths } from "expo-file-system";
import { bytesToHex } from "@noble/hashes/utils.js";

// Metro statically includes both files. Only dev clients may materialize an
// asset from Metro; a missing release resource must never fetch a hosted shell.
export async function readBundledPdfReader(): Promise<string> {
  const manifest =
    require("../../../.expo/native-pdf-reader-manifest.json") as {
      version: number;
      bytes: number;
      sha256: string;
    };
  const asset = Asset.fromModule(
    require("../../../.expo/native-pdf-reader.bin"),
  );
  if (asset.localUri && !new File(asset.localUri).exists) {
    asset.localUri = null;
    asset.downloaded = false;
  }
  if (!__DEV__ && !asset.localUri && /^(?:https?:)?\/\//i.test(asset.uri))
    throw new Error("Missing packaged PDF reader");
  await asset.downloadAsync();
  if (!asset.localUri) throw new Error("Missing PDF reader");
  const file = new File(asset.localUri);
  try {
    if (manifest.version !== 1 || file.size !== manifest.bytes)
      throw new Error("Invalid PDF reader manifest");
    const bytes = await file.bytes();
    const hash = await digest(CryptoDigestAlgorithm.SHA256, bytes);
    if (bytesToHex(new Uint8Array(hash)) !== manifest.sha256)
      throw new Error("Invalid PDF reader asset");
    return new TextDecoder().decode(bytes);
  } catch (error) {
    // Allow retry after OS cache eviction or a damaged materialized copy.
    if (asset.localUri.startsWith(Paths.cache.uri) && file.exists)
      file.delete();
    asset.localUri = null;
    asset.downloaded = false;
    throw error;
  }
}
