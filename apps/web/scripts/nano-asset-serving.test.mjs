import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { NANO_ENGLISH_FRONTEND } from "@lumoralingo/shared/speech/nano/catalog";
import { createServer } from "vite";
import { expect, it } from "vitest";
import frontendUrl from "../../../packages/shared/src/speech/nano/assets/english-frontend.bin?url";

it("serves the Nano frontend as the pinned gzip bytes", async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { host: "127.0.0.1", port: 0, ws: false, watch: null },
  });
  try {
    await server.listen();
    const url = new URL(frontendUrl, server.resolvedUrls.local[0]);
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    expect(response.status).toBe(200);
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.length).toBe(NANO_ENGLISH_FRONTEND.bytes);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      NANO_ENGLISH_FRONTEND.sha256,
    );
  } finally {
    await server.close();
  }
});
