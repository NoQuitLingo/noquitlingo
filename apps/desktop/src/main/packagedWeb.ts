import { readdir, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { extname, join, relative, sep } from "node:path";

// Keep Chromium storage stable across launches, separate from common API/dev
// ports. A failed bind must never navigate the privileged window to another app.
const host = "127.0.0.1";
const port = 42853;
const authority = `${host}:${port}`;
export const PACKAGED_WEB_ORIGIN = `http://${authority}`;

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
};

/** Static files only. Account requests use the separate native API transport. */
export async function startPackagedWeb(root: string): Promise<Server> {
  // Never turn request input into a filesystem path, even on Windows.
  const files = new Map<string, string>();
  for (const entry of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(`/${relative(root, path).split(sep).join("/")}`, path);
  }
  const index = files.get("/index.html");
  if (!index) throw new Error("Missing packaged web entry");
  // A successful HTML navigation alone would leave a blank window without JS.
  const entry = (await readFile(index, "utf8")).match(
    /<script\b[^>]*\bsrc="([^"]+)"/,
  )?.[1];
  if (!entry || !files.has(entry))
    throw new Error("Missing packaged web bundle");

  const server = createServer(async (request, response) => {
    const path = request.url?.split("?", 1)[0];
    if (
      request.headers.host !== authority ||
      (request.method !== "GET" && request.method !== "HEAD") ||
      !path?.startsWith("/") ||
      /^\/(?:api(?:\/|$)|\/)/i.test(path)
    ) {
      response.writeHead(404).end();
      return;
    }
    const asset = files.get(path);
    const navigation = request.headers.accept?.includes("text/html");
    if (!asset && path !== "/" && !navigation) {
      response.writeHead(404).end();
      return;
    }
    const file = asset ?? index;
    try {
      const bytes = await readFile(file);
      response.writeHead(200, {
        "Content-Type": types[extname(file)] ?? "application/octet-stream",
        "Content-Length": bytes.length,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(request.method === "HEAD" ? undefined : bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}
