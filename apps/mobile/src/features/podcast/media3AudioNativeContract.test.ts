import { readFileSync } from "node:fs";
import { URL as NodeURL, fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import type { NoQuitLingoMedia3AudioQueueItem } from "../../../modules/noquitlingo-media3-audio";
import { readNativeMedia3Source } from "./media3NativeSourceTestHelper";

const moduleRoot = new NodeURL(
  "../../../modules/noquitlingo-media3-audio/",
  import.meta.url,
);

function readModuleSource(relativePath: string): string {
  return readFileSync(
    fileURLToPath(new NodeURL(relativePath, moduleRoot)),
    "utf8",
  );
}

function nativeExportNames(source: string): string[] {
  return Array.from(
    source.matchAll(/\b(?:AsyncFunction|Function)\("([^"]+)"\)/g),
    ([, name]) => name,
  ).sort();
}

function declaredContractMethodNames(source: string): string[] {
  const contractBody = source.match(
    /export type NoQuitLingoMedia3AudioNativeModuleContract = \{([\s\S]*?)\n\};/,
  )?.[1];
  if (!contractBody) return [];

  return Array.from(
    contractBody.matchAll(/^  ([A-Za-z][A-Za-z0-9]*): \(/gm),
    ([, name]) => name,
  ).sort();
}

const queueItemContract = {
  episodeId: "episode-2",
  startPositionSeconds: 42,
  uri: "https://media.example/episode-2.mp3",
} satisfies NoQuitLingoMedia3AudioQueueItem;

void queueItemContract;

describe("NoQuitLingo Media3 native bridge contract", () => {
  it("declares every Kotlin native function in TypeScript", () => {
    const kotlinSource = readNativeMedia3Source();
    const declarationSource = readModuleSource(
      "src/NoQuitLingoMedia3Audio.types.ts",
    );

    expect(declaredContractMethodNames(declarationSource)).toEqual(
      nativeExportNames(kotlinSource),
    );
  });

  it("reads service state on the main thread and detaches without stopping playback", () => {
    const kotlinSource = readNativeMedia3Source();
    const getStatsDefinition = kotlinSource.match(
      /Function\("getStats"\) \{([\s\S]*?)\n    \}/,
    )?.[1];
    const onDestroyDefinition = kotlinSource.match(
      /OnDestroy \{([\s\S]*?)\n    \}/,
    )?.[1];

    expect(getStatsDefinition).toContain("runOnMainForResult");
    expect(onDestroyDefinition).toContain("runOnMainForResult");
    expect(onDestroyDefinition).toContain("detachCallbacks");
    expect(onDestroyDefinition).not.toContain(".stop(");
  });

  it("drops packets captured before a concurrent generation change", () => {
    const kotlinSource = readNativeMedia3Source();
    const offerPacket = kotlinSource.match(
      /private fun offerPacket\([\s\S]*?\n  \}/,
    )?.[0];

    expect(offerPacket).toContain(
      "packet.tapGeneration != tapGenerationCounter.get()",
    );
  });

  it("persists a durable progress fact before releasing native playback", () => {
    const kotlinSource = readNativeMedia3Source();
    const releasePlayback = kotlinSource.match(
      /private fun releasePlayback\([\s\S]*?\n  \}/,
    )?.[0];

    expect(releasePlayback).toBeDefined();
    expect(
      releasePlayback!.indexOf('recordProgressSnapshot("release"'),
    ).toBeGreaterThan(-1);
    expect(
      releasePlayback!.indexOf('recordProgressSnapshot("release"'),
    ).toBeLessThan(releasePlayback!.indexOf("player = null"));
    expect(releasePlayback!.indexOf("player = null")).toBeLessThan(
      releasePlayback!.indexOf("activePlayer?.release()"),
    );
  });
  it("updates current Media3 metadata in place", () => {
    const kotlinSource = readNativeMedia3Source();
    const methodStart = kotlinSource.indexOf(
      "internal fun updateCurrentMetadata",
    );
    const methodEnd = kotlinSource.indexOf(
      "internal fun setPcmEnabled",
      methodStart,
    );
    const method = kotlinSource.slice(methodStart, methodEnd);
    expect(method).toContain("currentItem.mediaId != metadata.episodeId");
    expect(method).toContain(
      "activePlayer.replaceMediaItem(currentIndex, updatedItem)",
    );
    expect(method).toContain('"mediaItemCount" to activePlayer.mediaItemCount');
    expect(method).toContain("positionMsBefore");
    expect(method).not.toContain("setMediaItems(");
  });
});
