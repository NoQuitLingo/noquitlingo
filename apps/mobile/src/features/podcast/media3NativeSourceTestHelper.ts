import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { URL as NodeURL, fileURLToPath } from "node:url";

const nativeSourceDirectory = fileURLToPath(
  new NodeURL(
    "../../../modules/noquitlingo-media3-audio/android/src/main/java/expo/modules/noquitlingomedia3audio/",
    import.meta.url,
  ),
);

export function readNativeMedia3Source(): string {
  return readdirSync(nativeSourceDirectory)
    .filter((name) => name.endsWith(".kt"))
    .sort()
    .map((name) => readFileSync(join(nativeSourceDirectory, name), "utf8"))
    .join("\n");
}
