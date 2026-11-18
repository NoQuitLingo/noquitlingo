import { afterEach, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createFeatureRegistry, defineFeatureData } from "./registry";
import { productFeatureRegistry } from "./productRegistry";
import { LocalDataRuntime } from "./runtime";
import { registerActivityCommands } from "./features/activity";
import { registerAudioContent } from "./features/audio";
import { registerLearning } from "./features/learning";
import { registerLibraryPreparation } from "./features/library";
import { registerNavigationPreparation } from "./features/navigation";
import { registerNotes } from "./features/notes";
import { registerPdfAnnotations } from "./features/annotations";
import { registerPodcastPreparation } from "./features/podcast";
import { registerPodcastActivity } from "./features/podcastActivity";
import { registerPodcastClips } from "./features/podcastClips";
import { registerPodcastLists } from "./features/podcastLists";
import { registerReadingPreparation } from "./features/reading";
import { registerReviewActivity } from "./features/reviewActivity";
import { registerStatisticsPreparation } from "./features/statistics";
import { registerVisualPreparation } from "./features/visual";
import { registerVocabulary } from "./features/vocabulary";
import { registerThumbnailPreparation } from "./features/images";

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((remove) => remove());
});
const unused = async (): Promise<never> => {
  throw new Error("Composition must not acquire data");
};
const feature = defineFeatureData({
  id: "example",
  preparation: {
    mode: "coordinated",
    owner: "example-owner",
    detail: "One bounded metadata batch.",
  },
  resources: [
    {
      id: "records",
      policy: "synced-records",
      owner: "example-owner",
      representation: 1,
      platforms: ["mobile"],
    },
  ],
  commands: [{ id: "example.save", mode: "local", owner: "example-owner" }],
});

it("rejects duplicate replay owners and missing preparation contracts", () => {
  expect(() =>
    createFeatureRegistry([feature, { ...feature, id: "second" }]),
  ).toThrow("invalid-data");
  expect(() =>
    defineFeatureData({
      ...feature,
      preparation: { ...feature.preparation, detail: " " },
    }),
  ).toThrow("invalid-data");
  expect(() =>
    defineFeatureData({
      ...feature,
      resources: [{ ...feature.resources[0], policy: "online-only" }],
    }),
  ).toThrow("invalid-data");
});

it("blocks undeclared handlers and requires both preparation and local replay wiring", () => {
  const runtime = new LocalDataRuntime(unused);
  cleanup.push(() => runtime.dispose());
  runtime.useFeatureRegistry(createFeatureRegistry([feature]), "mobile");
  expect(() =>
    runtime.registerCommand({ id: "undeclared.save", execute: unused }),
  ).toThrow("invalid-data");
  expect(() =>
    runtime.registerRecipe({
      id: "unknown",
      feature: "unknown",
      kind: "metadata",
      run: unused,
    }),
  ).toThrow("invalid-data");
  expect(() => runtime.assertFeatureComposition()).toThrow("invalid-data");
  runtime.registerCommand({ id: "example.save", execute: unused });
  expect(() => runtime.assertFeatureComposition()).toThrow("invalid-data");
  runtime.registerRecipe({
    id: "example:metadata",
    feature: "example",
    kind: "metadata",
    run: unused,
  });
  expect(() => runtime.assertFeatureComposition()).not.toThrow();
  expect(runtime.featureCoverage()[0]).toMatchObject({
    status: "registered",
    registeredCommands: ["example.save"],
    registeredRecipes: ["example:metadata"],
  });
});

it.each(["mobile", "desktop", "browser"] as const)(
  "composes the real product owners for %s without acquisition",
  (platform) => {
    const open = vi.fn(unused),
      request = vi.fn(unused);
    const runtime = new LocalDataRuntime(open);
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cleanup.push(
      () => runtime.dispose(),
      () => cache.dispose(),
    );
    runtime.useFeatureRegistry(productFeatureRegistry, platform);
    const images = { prepare: vi.fn(unused) };
    const bookmarkStorage = {
      getItem: vi.fn(unused),
      setItem: vi.fn(unused),
      removeItem: vi.fn(unused),
    };
    cleanup.push(registerActivityCommands(runtime));
    registerReviewActivity(runtime);
    cleanup.push(registerPodcastActivity(runtime));
    cleanup.push(registerPodcastLists(runtime));
    cleanup.push(registerNotes(runtime));
    cleanup.push(registerPdfAnnotations(runtime));
    cleanup.push(registerVocabulary(runtime));
    cleanup.push(registerAudioContent(runtime, cache, request));
    cleanup.push(
      registerPodcastClips(
        runtime,
        {
          sha256: unused,
          files: {
            read: unused,
            write: unused,
            open: unused,
            remove: unused,
            list: unused,
          },
        },
        request,
      ),
    );
    cleanup.push(registerStatisticsPreparation(runtime));
    cleanup.push(registerPodcastPreparation(runtime, request));
    cleanup.push(registerLibraryPreparation(runtime, request));
    cleanup.push(registerLearning(runtime, { cache, request, images }));
    cleanup.push(registerThumbnailPreparation(runtime, images));
    cleanup.push(
      registerVisualPreparation(runtime, request, cache, images, () => {
        throw new Error("No acquisition");
      }),
    );
    cleanup.push(
      registerNavigationPreparation(runtime, request, bookmarkStorage),
    );
    cleanup.push(
      registerReadingPreparation(runtime, request, cache, undefined, images),
    );
    expect(() => runtime.assertFeatureComposition()).not.toThrow();
    const coverage = runtime.featureCoverage();
    expect(coverage.every((row) => row.status === "registered")).toBe(true);
    expect(coverage.find((row) => row.feature === "preferences")).toMatchObject(
      {
        registeredCommands: [],
        registeredRecipes: [],
        preparation: { mode: "delegated" },
      },
    );
    expect(
      coverage.some(
        (row) =>
          row.feature === "account-capabilities" &&
          row.resource === "retained-profile",
      ),
    ).toBe(platform !== "browser");
    expect(
      coverage.find((row) => row.feature === "pdf-annotations"),
    ).toMatchObject({
      registeredCommands: ["annotations.edit"],
      registeredRecipes: ["annotations:active"],
    });
    expect(request).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(images.prepare).not.toHaveBeenCalled();
  },
);
