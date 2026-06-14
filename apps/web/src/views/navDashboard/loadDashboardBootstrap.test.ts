import { describe, expect, it } from "vitest";

import {
  loadDashboardHomeBootstrap,
} from "./loadDashboardBootstrap";

describe("loadDashboardHomeBootstrap", () => {
  it("loads home summary without full source-card fetchers", async () => {
    const bootstrap = loadDashboardHomeBootstrap({
      getContinueItems: async () => ({ items: [{ id: "continue" }] }),
      getSourceSummary: async () => ({
        collections: {
          reading: { count: 1, previews: [] },
          podcast: { count: 2, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      }),
    });

    await expect(bootstrap.critical).resolves.toEqual({
      continueItems: [{ id: "continue" }],
    });
    await expect(bootstrap.sourceSummary).resolves.toMatchObject({
      collections: {
        reading: { count: 1 },
        podcast: { count: 2 },
      },
    });
  });
});
