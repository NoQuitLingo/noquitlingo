import { createServer } from "vite";

const port = Number(process.argv[2]);
let ready = false;

const server = await createServer({
  cacheDir: `node_modules/.vite-playwright-${port}`,
  optimizeDeps: {
    // Scan the app, not prototype or Storybook HTML. The Nano worker's lazy
    // WASM import is missed by the scan and would reload an active test page.
    entries: ["src/main.tsx"],
    include: ["onnxruntime-web/wasm"],
  },
  server: { host: "127.0.0.1", port, strictPort: true },
  plugins: [
    {
      name: "lumoralingo-playwright-readiness",
      configureServer(server) {
        server.middlewares.use("/__playwright-ready", (_request, response) => {
          response.writeHead(ready ? 204 : 503).end();
        });
      },
    },
  ],
});

try {
  await server.listen();
  // A successful HTML response says nothing about the cold transform graph.
  // Transform the shell before Chromium starts, without running the app, auth,
  // or route-specific UI outside the tests.
  await Promise.all(
    ["/src/main.jsx", "/src/App.tsx", "/src/lib/browserRuntime.ts"].map(
      async (url) => {
        if (!(await server.transformRequest(url)))
          throw new Error(`Cannot prepare the Playwright app shell: ${url}`);
      },
    ),
  );
  await server.waitForRequestsIdle();
  ready = true;
} catch (error) {
  await server.close();
  throw error;
}
