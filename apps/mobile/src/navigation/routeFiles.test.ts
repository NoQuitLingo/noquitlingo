import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { mapBackendRouteToMobile } from "../utils/mobileRouteMapper";
import { mobileRoutes } from "./routes";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../app");

const routeFileExists = (relativePath: string) =>
  existsSync(resolve(appDir, relativePath));

describe("mobile Expo route file contracts", () => {
  it.each([
    {
      name: "reading source detail",
      route: mapBackendRouteToMobile("/reading?source_id=source id"),
      routePattern: /^\/reading\/[^/]+$/,
      routeFile: "reading/[id].tsx",
    },
    {
      name: "podcast feed detail",
      route: mobileRoutes.podcastFeed("feed id"),
      routePattern: /^\/podcast\/[^/]+$/,
      routeFile: "podcast/[id].tsx",
    },
    {
      name: "unified podcast player",
      route: mobileRoutes.unifiedPlayer("podcast", "episode id"),
      routePattern: /^\/player\/podcast\/[^/]+$/,
      routeFile: "player/[sourceType]/[contentId].tsx",
    },
    {
      name: "unified audiobook player",
      route: mobileRoutes.unifiedPlayer("audiobook", "book id"),
      routePattern: /^\/player\/audiobook\/[^/]+$/,
      routeFile: "player/[sourceType]/[contentId].tsx",
    },
    {
      name: "comic reader",
      route: mobileRoutes.comicReader("comic id"),
      routePattern: /^\/comic\/[^/]+$/,
      routeFile: "comic/[itemId].tsx",
    },
    {
      name: "podcast review session",
      route: "/review/podcast/44",
      routePattern: /^\/review\/podcast\/[^/]+$/,
      routeFile: "review/podcast/[itemId].tsx",
    },
  ])(
    "keeps $name backed by an app route file",
    ({ route, routePattern, routeFile }) => {
      expect(route).toMatch(routePattern);
      expect(routeFileExists(routeFile)).toBe(true);
    },
  );
});
