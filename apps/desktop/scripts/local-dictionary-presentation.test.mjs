import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  chmod,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopDictionaryCatalog } from "../out/main/localDictionaryCatalog.js";
import { DesktopDictionaryPresentation } from "../out/main/localDictionaryPresentation.js";
import { prepareDictionaryDocument } from "../out/main/localDictionaryPolicy.js";
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const core = join(repo, "packages/native/mdict-reader/target/release");
const suffix = process.platform === "win32" ? ".exe" : "";
const temp = await mkdtemp(join(tmpdir(), "lumora-dictionary-presentation-"));
const originals = join(temp, "originals");
const area = join(temp, "app");
let catalog;
let presenter;
const theme = {
  background: "#fff",
  foreground: "#111",
  link: "#222",
  border: "#333",
  fontFamily: "Arial, sans-serif",
  fontSize: 16,
  lineHeight: 1.5,
  colorScheme: "light",
};
try {
  await mkdir(originals);
  await mkdir(area);
  assert.equal(
    spawnSync(join(core, "mdict-fixture" + suffix), [originals]).status,
    0,
  );
  const names = ["example.mdx", "example.mdd", "example.css"];
  const before = await Promise.all(
    names.map((name) => readFile(join(originals, name))),
  );
  if (process.platform !== "win32")
    for (const name of names) await chmod(join(originals, name), 0o444);
  catalog = new DesktopDictionaryCatalog(
    area,
    join(core, "mdict-host" + suffix),
    true,
    async () => originals,
  );
  presenter = new DesktopDictionaryPresentation(
    catalog,
    await readFile(
      join(
        repo,
        "packages/shared/src/localDictionaries/presentation/bridge.js",
      ),
      "utf8",
    ).then((bridge) => bridge.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n")),
  );
  const ok = async (promise) => {
    const r = await promise;
    assert.equal(r.status, "ok", JSON.stringify(r));
    return r.data;
  };
  const linked = await ok(
    catalog.request({ operation: "link", requestId: "link" }),
  );
  const source = linked.sources[0];
  await ok(
    catalog.request({
      operation: "resources-assign",
      installationId: source.installationId,
      grantRevision: "unconfigured",
      assignments: [
        { kind: "file", path: "example.mdd" },
        { kind: "file", path: "example.css" },
      ],
      requestId: "assign-resources",
    }),
  );
  await ok(
    catalog.request({
      operation: "enabled",
      installationId: source.installationId,
      enabled: true,
    }),
  );
  const lookup = await ok(
    catalog.request({
      operation: "lookup",
      installationId: source.installationId,
      query: "apple",
      offset: 0,
      requestId: "lookup",
    }),
  );
  const documentId = lookup.body.documents[0].documentId;
  const doc = await ok(
    catalog.request({
      operation: "document",
      installationId: source.installationId,
      revision: lookup.revision,
      documentId,
      requestId: "document",
    }),
  );
  const begin = () =>
    ok(
      presenter.request({
        operation: "presentation-begin",
        installationId: source.installationId,
        revision: lookup.revision,
        documentId,
        requestId: randomUUID(),
      }),
    );
  const session = await begin();
  const scoped = {
    presentationId: session.presentationId,
    capability: session.capability,
  };
  const inlinePng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=",
    "base64",
  );
  const prepared = await prepareDictionaryDocument({
    text:
      doc.text +
      `<img src="data:image/png;base64,${inlinePng.toString("base64")}">`,
    stylesheets: doc.stylesheets,
    assetBase: session.assetBase,
    stylesheet: async (path) =>
      (
        await ok(
          presenter.request({
            operation: "presentation-stylesheet",
            ...scoped,
            path,
            requestId: randomUUID(),
          }),
        )
      ).stylesheet,
  });
  const published = await ok(
    presenter.request({
      operation: "presentation-publish",
      ...scoped,
      prepared,
      theme,
      requestId: "publish",
    }),
  );
  const page = await presenter.respond(new Request(published.url));
  assert.equal(page.status, 200);
  assert.ok(
    page.headers.get("content-security-policy").includes("connect-src 'none'"),
  );
  const text = await page.text();
  assert.ok(text.includes("Authored fruit fixture"));
  const embeddedBridge = text.match(/<script\b[^>]*>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(embeddedBridge);
  // HTML input preprocessing normalizes both CRLF and lone CR before CSP
  // computes an inline script hash. Exercise CRLF even on a Unix checkout.
  const parsedBridgeHash = createHash("sha256")
    .update(embeddedBridge.replace(/\r\n?/g, "\n"))
    .digest("base64");
  assert.ok(
    page.headers
      .get("content-security-policy")
      .includes(`script-src 'sha256-${parsedBridgeHash}'`),
    "CSP must authorize the actual HTML-parsed trusted bridge bytes",
  );
  assert.ok(!text.includes(originals));
  const image = prepared.assets.find((a) => a.path === "img/test.gif");
  const imageResponse = await presenter.respond(
    new Request(session.assetBase + image.id),
  );
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get("content-type"), "image/gif");
  assert.equal(
    Buffer.from(await imageResponse.arrayBuffer())
      .subarray(0, 6)
      .toString(),
    "GIF89a",
  );
  assert.equal(imageResponse.headers.get("x-content-type-options"), "nosniff");
  const inline = prepared.assets.find((asset) => asset.data !== undefined);
  assert.ok(inline);
  const inlineResponse = await presenter.respond(
    new Request(session.assetBase + inline.id),
  );
  assert.equal(inlineResponse.status, 200);
  assert.equal(inlineResponse.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await inlineResponse.arrayBuffer()), inlinePng);
  assert.ok(!page.headers.get("content-security-policy").includes("data:"));
  const audio = prepared.links.find((l) => l.kind === "audio");
  const action = await ok(
    presenter.request({
      operation: "presentation-action",
      ...scoped,
      linkId: audio.id,
    }),
  );
  assert.equal(action.link.kind, "audio");
  const clip = await presenter.respond(
    new Request(action.audioUrl, { headers: { Range: "bytes=0-11" } }),
  );
  assert.equal(clip.status, 206);
  const clipBytes = Buffer.from(await clip.arrayBuffer());
  assert.equal(clipBytes.subarray(0, 4).toString(), "RIFF");
  assert.equal(clipBytes.readUInt32LE(4), 16036);
  assert.equal(clipBytes.subarray(8, 12).toString(), "WAVE");
  const entry = prepared.links.find((l) => l.kind === "entry");
  assert.equal(
    (
      await ok(
        presenter.request({
          operation: "presentation-action",
          ...scoped,
          linkId: entry.id,
        }),
      )
    ).link.word,
    "US",
  );
  for (const request of [
    new Request("file:///etc/passwd"),
    new Request("https://remote.test/image.png"),
    new Request(session.assetBase + "a999"),
    new Request(session.assetBase + image.id + "?path=/etc/passwd"),
    new Request(published.url.replace(session.capability, "wrong-capability")),
    new Request(published.url, { method: "POST" }),
  ])
    assert.equal((await presenter.respond(request)).status, 403);
  assert.equal(
    (
      await presenter.request({
        operation: "presentation-stylesheet",
        ...scoped,
        path: "../private.css",
        requestId: "bad",
      })
    ).status,
    "error",
  );
  await ok(
    catalog.request({
      operation: "theme",
      installationId: source.installationId,
      themeMode: "dictionary",
    }),
  );
  const changed = await ok(
    presenter.request({
      operation: "presentation-theme",
      ...scoped,
      theme: {
        ...theme,
        colorScheme: "dark",
        background: "#111",
        foreground: "#eee",
      },
    }),
  );
  assert.equal(changed.preserveColors, true);
  assert.equal(
    (await presenter.respond(new Request(published.url))).status,
    200,
  );
  presenter.retire();
  assert.equal(
    (await presenter.respond(new Request(published.url))).status,
    403,
  );
  const next = await begin();
  assert.notEqual(next.capability, session.capability);
  assert.equal(
    (
      await presenter.request({
        operation: "presentation-theme",
        ...scoped,
        theme,
      })
    ).code,
    "source-changed",
  );
  await ok(
    presenter.request({
      operation: "presentation-close",
      presentationId: next.presentationId,
      capability: next.capability,
    }),
  );
  const live = await begin();
  const cached = await prepareDictionaryDocument({
    text: "<p>Authored cache fixture</p>",
    assetBase: live.assetBase,
  });
  const cachedPage = await ok(
    presenter.request({
      operation: "presentation-publish",
      presentationId: live.presentationId,
      capability: live.capability,
      prepared: cached,
      theme,
      requestId: "cache-publish",
    }),
  );
  if (process.platform !== "win32")
    await chmod(join(originals, "example.css"), 0o644);
  await writeFile(
    join(originals, "example.css"),
    before[2].toString() + "p{margin:1em}",
  );
  assert.equal(
    (await presenter.respond(new Request(cachedPage.url))).status,
    403,
    "cached text-only document reuse observes external replacement without any intervening reader/asset request",
  );
  assert.equal(
    (
      await presenter.request({
        operation: "presentation-theme",
        presentationId: live.presentationId,
        capability: live.capability,
        theme,
      })
    ).code,
    "source-changed",
  );
  await writeFile(join(originals, "example.css"), before[2]);
  await ok(
    catalog.request({
      operation: "unlink",
      folderId: linked.folders[0].folderId,
    }),
  );
  for (let i = 0; i < names.length; i++)
    assert.deepEqual(await readFile(join(originals, names[i])), before[i]);
  console.log(
    "PASS Node/native scoped presentation: readonly originals, inert CSS, GIF/audio, Range, closed links, deny-all URI/method/capability cases, theme-only updates, retirement/replacement, unlink/integrity. Not an Electron GUI acceptance test.",
  );
} finally {
  presenter?.retire();
  await catalog?.close();
  if (process.platform !== "win32")
    for (const name of ["example.mdx", "example.mdd", "example.css"])
      await chmod(join(originals, name), 0o644).catch(() => undefined);
  await rm(temp, { recursive: true, force: true });
}
