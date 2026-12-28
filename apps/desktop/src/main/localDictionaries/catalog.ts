import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  absentFromCompletedScan,
  pairDictionaryFiles,
  validateLocalDictionaryRequest,
  LOCAL_DICTIONARY_LIMITS as L,
  type DeviceCatalog,
  type DeviceDocument,
  type DeviceLookupResult,
  type DeviceSource,
  type DiscoveredFile,
  type LocalDictionaryResponse,
  type LocalDictionaryRequest,
  type DeviceResourceConfiguration,
  type DictionaryResourceAssignment,
  type DictionaryResourceGrant,
  isDictionaryResourceAssigned,
  isDictionaryResourcePath,
  validateDictionaryResourceAssignments,
  DictionaryWorkBudget,
  DictionaryWorkLimitError,
} from "@noquitlingo/shared/local-dictionaries";
import { DictionaryHostError, runDictionaryHelper } from "./helper";

type Folder = DeviceCatalog["folders"][number] & {
  root: string;
  nativeIdentity: string;
};
type Source = DeviceSource & {
  mdx: DiscoveredFile;
  mdds: DiscoveredFile[];
  companions: DiscoveredFile[];
  resourceRoot: string;
  stylesheets: string[];
  resourceSuggestions?: DictionaryResourceAssignment[];
  resourceGrant?: DictionaryResourceGrant;
  index?: string;
};
type Stored = {
  version: 1;
  folders: Folder[];
  sources: Source[];
};
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function fail(code: string): never {
  throw new DictionaryHostError(code);
}
const alive = (signal: AbortSignal) => {
  if (signal.aborted) fail("cancelled");
};
const companionExtension =
  /\.(css|js|ini|json|txt|xml|svg|png|jpe?g|gif|webp|woff2?|ttf|otf|mp3|wav|ogg|m4a)$/i;

/** Checked at discovery AND open. Never follow dictionary-tree symlinks. */
export async function scopedFile(
  root: string,
  logical: string,
): Promise<string> {
  if (
    !logical ||
    logical.includes("\0") ||
    logical.includes("\\") ||
    isAbsolute(logical) ||
    logical.split("/").some((p) => !p || p === "." || p === "..")
  )
    fail("invalid-request");
  let current = root;
  for (const segment of logical.split("/")) {
    current = join(current, segment);
    if ((await lstat(current)).isSymbolicLink()) fail("unsupported");
  }
  const canonical = await realpath(current);
  const rel = relative(root, canonical);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
    fail("invalid-request");
  return canonical;
}
async function observeFile(
  root: string,
  logical: string,
): Promise<DiscoveredFile> {
  const path = await scopedFile(root, logical);
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const metadata = await fd.stat({ bigint: true });
    if (!metadata.isFile() || metadata.size > BigInt(Number.MAX_SAFE_INTEGER))
      fail("unsupported");
    const sample = Buffer.alloc(
      Number(metadata.size < 8192n ? metadata.size : 8192n),
    );
    const first = Math.min(4096, sample.length);
    await fd.read(sample, 0, first, 0);
    if (sample.length > first)
      await fd.read(
        sample,
        first,
        sample.length - first,
        Number(metadata.size) - (sample.length - first),
      );
    const after = await fd.stat({ bigint: true });
    if (after.size !== metadata.size || after.mtimeNs !== metadata.mtimeNs)
      fail("source-changed");
    const native = `${metadata.dev}:${metadata.ino}`;
    return {
      fileId: hash(native),
      relativePath: logical,
      size: metadata.size.toString(),
      identity: hash(
        `${native}:${metadata.size}:${metadata.mtimeNs}:${hash(sample.toString("base64"))}`,
      ),
    };
  } finally {
    await fd.close();
  }
}
export async function scanDictionaryRoot(root: string, signal: AbortSignal) {
  const files: DiscoveredFile[] = [];
  const completed = new Set<string>();
  const seen = new Set<string>();
  let count = 0;
  let partial = false;
  async function visit(logical: string, depth: number): Promise<void> {
    alive(signal);
    if (depth > L.depth) {
      partial = true;
      return;
    }
    let directory;
    try {
      directory = await opendir(join(root, logical), { bufferSize: 64 });
    } catch {
      partial = true;
      return;
    }
    let healthy = true;
    try {
      for await (const child of directory) {
        alive(signal);
        if (++count > L.scanItems || files.length >= L.files) {
          partial = true;
          healthy = false;
          break;
        }
        if (child.isSymbolicLink()) continue;
        const name = logical ? `${logical}/${child.name}` : child.name;
        if (child.isDirectory()) await visit(name, depth + 1);
        else if (child.isFile()) {
          seen.add(name);
          if (/\.(mdx|mdd)$/i.test(name) || companionExtension.test(name)) {
            try {
              files.push(await observeFile(root, name));
            } catch {
              healthy = false;
              partial = true;
            }
          }
        }
      }
    } catch (e) {
      if (signal.aborted) throw e;
      partial = true;
      healthy = false;
    }
    if (healthy) completed.add(logical);
  }
  await visit("", 0);
  return { files, completed, seen, partial };
}

export class DesktopDictionaryCatalog {
  private stored: Stored = {
    version: 1,
    folders: [],
    sources: [],
  };
  private operation?: DeviceCatalog["operation"];
  private ready: Promise<void>;
  private restoreError = false;
  private tail: Promise<unknown> = Promise.resolve();
  private jobs = new Map<string, AbortController>();
  private refs = new Map<
    string,
    { source: string; revision: string; ordinal: string }
  >();
  private listeners = new Set<() => void>();
  private helpers = new Set<Promise<unknown>>();
  // Aggregate across all current and retired callers. Helper completion means
  // child 'close', not the cancellation notification or an observer deadline.
  private helperBudget = new DictionaryWorkBudget({
    active: 2,
    jobs: L.jobs,
    bytes: 128 * 1024 * 1024,
  });
  private persistTail: Promise<unknown> = Promise.resolve();
  private preparationTail: Promise<unknown> = Promise.resolve();
  private preparations = new Map<
    string,
    { source: Source; controller: AbortController; work: Promise<unknown> }
  >();
  private closed = false;
  constructor(
    private area: string,
    private executable: string,
    private supported: boolean,
    private pick: () => Promise<string | null>,
  ) {
    this.ready = this.restore().catch(() => {
      this.restoreError = true;
    });
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private emit() {
    for (const listener of this.listeners) listener();
  }
  private async restore() {
    await mkdir(this.area, { recursive: true, mode: 0o700 });
    await mkdir(join(this.area, "indexes"), { recursive: true, mode: 0o700 });
    try {
      const catalogPath = join(this.area, "catalog.json");
      if ((await stat(catalogPath)).size > 2 * 1024 * 1024)
        fail("limit-exceeded");
      const data: Stored = JSON.parse(await readFile(catalogPath, "utf8"));
      if (
        data.version !== 1 ||
        !Array.isArray(data.folders) ||
        !Array.isArray(data.sources) ||
        data.folders.length > L.folders ||
        data.sources.length > L.sources
      )
        fail("invalid-request");
      if (
        data.folders.some(
          (f) =>
            !isAbsolute(f.root) || !/^[a-zA-Z0-9_-]{1,100}$/.test(f.folderId),
        ) ||
        data.sources.some(
          (s) =>
            !data.folders.some((f) => f.folderId === s.folderId) ||
            !/^[a-zA-Z0-9_-]{1,100}$/.test(s.installationId) ||
            typeof s.enabled !== "boolean",
        )
      )
        fail("invalid-request");
      for (const source of data.sources) {
        if (source.resourceSuggestions) {
          source.resourceSuggestions = validateDictionaryResourceAssignments(
            source.resourceSuggestions,
          ).filter((assignment) => assignment.kind === "file");
        }
        if (source.resourceGrant) {
          if (!/^[a-zA-Z0-9_-]{1,100}$/.test(source.resourceGrant.revision))
            fail("invalid-request");
          source.resourceGrant.assignments =
            validateDictionaryResourceAssignments(
              source.resourceGrant.assignments,
            );
        }
        if (
          !Array.isArray(source.mdds) ||
          !Array.isArray(source.companions) ||
          source.mdds.length > 32 ||
          source.companions.length > L.files ||
          !/^\d+$/.test(source.indexBytes) ||
          Number(source.indexBytes) > L.sourceIndexBytes
        )
          fail("invalid-request");
        if (
          source.index &&
          (dirname(source.index) !==
            join(this.area, "indexes", source.installationId) ||
            !/^[a-f0-9-]{36}\.index$/.test(basename(source.index)))
        )
          fail("invalid-request");
      }
      this.stored = {
        version: 1,
        folders: data.folders,
        sources: data.sources,
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        throw new DictionaryHostError("read-failed");
    }
    // No mandatory rescan or backend startup. Check registrations in place.
    for (const folder of this.stored.folders) {
      try {
        const m = await stat(folder.root, { bigint: true });
        folder.status =
          `${m.dev}:${m.ino}` === folder.nativeIdentity ? "ready" : "missing";
      } catch {
        folder.status = "permission-required";
      }
    }
    for (const source of this.stored.sources) {
      try {
        await this.assertIdentity(source);
      } catch {
        /* source-specific state */
      }
    }
    await this.cleanDerivedFiles();
    // Old catalogs and interrupted preparation resume without another user step.
    for (const source of this.stored.sources) {
      if (source.index) {
        const valid = await stat(source.index)
          .then((m) => m.isFile() && m.size === Number(source.indexBytes))
          .catch(() => false);
        if (!valid) {
          source.index = undefined;
          source.indexBytes = "0";
        }
      }
      if (source.status === "preparing") source.status = "ready";
    }
    if (this.schedulePreparations()) await this.persist();
  }
  private async cleanDerivedFiles() {
    const indexes = await opendir(join(this.area, "indexes"));
    for await (const directory of indexes) {
      if (!directory.isDirectory() || !/^[a-f0-9-]{36}$/.test(directory.name))
        continue;
      // A background builder owns its staged and newly published files until
      // its catalog commit. Never sweep a live preparation's namespace.
      if (this.preparations.has(directory.name)) continue;
      const root = join(this.area, "indexes", directory.name);
      const files = await opendir(root);
      for await (const file of files) {
        const path = join(root, file.name);
        if (
          (file.isDirectory() && file.name.startsWith("mdict-stage-")) ||
          (file.isFile() &&
            /^[a-f0-9-]{36}\.index$/.test(file.name) &&
            !this.stored.sources.some((s) => s.index === path))
        )
          await rm(path, { recursive: file.isDirectory(), force: true });
      }
    }
  }
  snapshot(): DeviceCatalog {
    return {
      supported: this.supported,
      qualified: false,
      folders: this.stored.folders.map(
        ({ root: _root, nativeIdentity: _identity, ...folder }) => folder,
      ),
      sources: this.stored.sources
        .map(
          ({
            mdx: _mdx,
            mdds: _mdds,
            companions: _companions,
            resourceRoot: _root,
            stylesheets: _css,
            index: _index,
            resourceSuggestions: _resourceSuggestions,
            resourceGrant,
            ...source
          }) => ({
            ...source,
            resourcesConfigured: !!resourceGrant,
            resourceGrantRevision: resourceGrant?.revision ?? "unconfigured",
          }),
        )
        .sort((a, b) => a.order - b.order),
      operation: this.operation,
    };
  }
  private persist(): Promise<void> {
    const serialized = JSON.stringify(this.stored);
    const work = this.persistTail
      .catch(() => undefined)
      .then(() => this.writeCatalog(serialized));
    this.persistTail = work;
    return work;
  }
  private async writeCatalog(serialized: string) {
    const stage = join(this.area, "catalog-" + randomUUID() + ".tmp");
    try {
      const fd = await open(stage, "wx", 0o600);
      try {
        await fd.writeFile(serialized);
        await fd.sync();
      } finally {
        await fd.close();
      }
      await rename(stage, join(this.area, "catalog.json"));
    } finally {
      await rm(stage, { force: true });
    }
    this.emit();
  }
  private folder(id: string): Folder {
    return (
      this.stored.folders.find((f) => f.folderId === id) ??
      fail("invalid-request")
    );
  }
  private source(id: string): Source {
    return (
      this.stored.sources.find((s) => s.installationId === id) ??
      fail("missing")
    );
  }
  private invalidate(source: Source, code: string) {
    source.status =
      code === "missing"
        ? "missing"
        : code === "permission-required"
          ? "permission-required"
          : "error";
    source.code = code as Source["code"];
    source.revision = hash(source.revision + randomUUID());
    for (const [id, ref] of this.refs)
      if (ref.source === source.installationId) this.refs.delete(id);
    this.emit();
  }
  private async assertFolderAccess(folder: Folder) {
    if (folder.status !== "ready") fail(folder.status);
    const { root, nativeIdentity } = folder;
    const permitted = await stat(root, { bigint: true })
      .then(
        async (metadata) =>
          metadata.isDirectory() &&
          `${metadata.dev}:${metadata.ino}` === nativeIdentity &&
          (await realpath(root)) === root,
      )
      .catch(() => false);
    if (folder.root !== root || folder.nativeIdentity !== nativeIdentity)
      fail("source-changed");
    if (permitted) return;
    folder.status = "permission-required";
    this.emit();
    void this.persist().catch(() => undefined);
    fail("permission-required");
  }
  private async assertIdentity(source: Source) {
    const folder = this.folder(source.folderId);
    try {
      await this.assertFolderAccess(folder);
      if (
        (await observeFile(folder.root, source.mdx.relativePath)).identity !==
        source.mdx.identity
      )
        fail("source-changed");
      // Missing optional assets do not erase usable dictionary text. Any
      // changed media still retires the whole presentation generation.
      let changed = false;
      const observeOptional = async (files: DiscoveredFile[]) => {
        const next: DiscoveredFile[] = [];
        for (const file of files) {
          try {
            const observed = await observeFile(folder.root, file.relativePath);
            next.push(observed);
            changed ||= observed.identity !== file.identity;
          } catch {
            changed = true;
            if (!source.warnings.includes("media-unavailable"))
              source.warnings.push("media-unavailable");
          }
        }
        return next;
      };
      source.mdds = await observeOptional(source.mdds);
      source.companions = await observeOptional(source.companions);
      if (changed) {
        source.revision = hash(source.revision + randomUUID());
        for (const [id, ref] of this.refs)
          if (ref.source === source.installationId) this.refs.delete(id);
        this.emit();
      }
    } catch (e) {
      const code =
        e instanceof DictionaryHostError
          ? e.code
          : (e as NodeJS.ErrnoException).code === "ENOENT"
            ? "missing"
            : "permission-required";
      this.invalidate(source, code);
      throw new DictionaryHostError(code);
    }
  }
  private async helper(
    command: Record<string, unknown>,
    signal: AbortSignal,
    input?: Uint8Array,
  ) {
    // Covers bounded stdout chunks, concatenation and JSON decoding owned by
    // this host. Native parser working-memory limits remain separately enforced.
    const work = this.helperBudget
      .run(signal, 64 * 1024 * 1024, () =>
        runDictionaryHelper(this.executable, command, signal, input),
      )
      .catch((error) => {
        if (error instanceof DictionaryWorkLimitError)
          throw new DictionaryHostError(error.code);
        throw error;
      });
    this.helpers.add(work);
    try {
      return await work;
    } finally {
      this.helpers.delete(work);
    }
  }
  private async resourceConfiguration(
    request: Extract<LocalDictionaryRequest, { operation: "resources-list" }>,
    signal: AbortSignal,
  ): Promise<DeviceResourceConfiguration> {
    const source = this.source(request.installationId);
    const folder = this.folder(source.folderId);
    await this.assertFolderAccess(folder);
    const directory = request.directory
      ? await scopedFile(folder.root, request.directory)
      : folder.root;
    const entries: DeviceResourceConfiguration["entries"] = [];
    const listing = await opendir(directory);
    let visited = 0;
    for await (const entry of listing) {
      alive(signal);
      if (++visited > L.scanItems) fail("limit-exceeded");
      const path =
        (request.directory ? request.directory + "/" : "") + entry.name;
      if (
        entry.isSymbolicLink() ||
        !isDictionaryResourcePath(path) ||
        (!entry.isFile() && !entry.isDirectory())
      )
        continue;
      // Listing is a setup suggestion, not an admission decision or file read.
      entries.push({ kind: entry.isDirectory() ? "directory" : "file", path });
    }
    entries.sort(
      (a, b) =>
        (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    );
    await this.assertFolderAccess(folder);
    return {
      installationId: source.installationId,
      grantRevision: source.resourceGrant?.revision ?? "unconfigured",
      assignments: source.resourceGrant?.assignments ?? [],
      suggestedAssignments: source.resourceGrant
        ? undefined
        : source.resourceSuggestions,
      directory: request.directory,
      entries: entries.slice(request.offset, request.offset + 128),
      ...(request.offset + 128 < entries.length
        ? { nextOffset: request.offset + 128 }
        : {}),
    };
  }
  private async assignResources(
    request: Extract<LocalDictionaryRequest, { operation: "resources-assign" }>,
    signal: AbortSignal,
  ) {
    const source = this.source(request.installationId);
    if (
      (source.resourceGrant?.revision ?? "unconfigured") !==
      request.grantRevision
    )
      fail("source-changed");
    const assignments = validateDictionaryResourceAssignments(
      request.assignments,
    );
    if (
      source.resourceGrant &&
      JSON.stringify(assignments) ===
        JSON.stringify(source.resourceGrant.assignments)
    )
      return;
    const root = this.folder(source.folderId).root;
    for (const assignment of assignments) {
      alive(signal);
      const path = assignment.path
        ? await scopedFile(root, assignment.path)
        : root;
      const metadata = await stat(path);
      if (
        assignment.kind === "directory"
          ? !metadata.isDirectory()
          : !metadata.isFile()
      )
        fail("invalid-request");
    }
    const discovered = await scanDictionaryRoot(root, signal);
    const grant = { revision: randomUUID(), assignments };
    const selected = discovered.files.filter((file) =>
      isDictionaryResourceAssigned(grant, file.relativePath),
    );
    // Explicit files are not limited to discovery's extension suggestions.
    for (const assignment of assignments.filter((a) => a.kind === "file")) {
      if (!selected.some((f) => f.relativePath === assignment.path))
        selected.push(await observeFile(root, assignment.path));
    }
    const archives = selected.filter((f) => /\.mdd$/i.test(f.relativePath));
    if (archives.length > 32 || selected.length > L.files)
      fail("limit-exceeded");
    await this.assertIdentity(source);
    alive(signal);
    if (!this.stored.sources.includes(source)) fail("source-changed");
    this.preparations.get(source.installationId)?.controller.abort();
    source.resourceGrant = grant;
    source.resourceSuggestions = undefined;
    source.mdds = archives;
    source.companions = selected.filter(
      (f) => !/\.(mdx|mdd)$/i.test(f.relativePath),
    );
    const pair = pairDictionaryFiles([source.mdx, ...source.companions])[0];
    source.stylesheets = pair?.stylesheets ?? [];
    source.revision = hash(source.revision + grant.revision);
    for (const [id, ref] of this.refs)
      if (ref.source === source.installationId) this.refs.delete(id);
    // Invalidate native presentations immediately, before awaiting persistence.
    // Resource changes do not discard a valid MDX key index.
    this.emit();
    await this.persist();
  }
  private schedulePreparations() {
    let scheduled = false;
    for (const source of [...this.stored.sources].sort(
      (a, b) => a.order - b.order,
    )) {
      if (
        this.closed ||
        !this.supported ||
        !source.enabled ||
        source.index ||
        !["ready", "preparing"].includes(source.status) ||
        this.preparations.has(source.installationId)
      )
        continue;
      scheduled = true;
      source.status = "preparing";
      source.code = undefined;
      const controller = new AbortController();
      const owner = {
        source,
        controller,
        work: Promise.resolve() as Promise<unknown>,
      };
      this.preparations.set(source.installationId, owner);
      owner.work = this.preparationTail
        .catch(() => undefined)
        .then(async () => {
          alive(controller.signal);
          if (!source.enabled || !this.stored.sources.includes(source))
            fail("cancelled");
          await this.prepareIndex(source, controller.signal);
        })
        .catch(async (error) => {
          if (!this.stored.sources.includes(source) || this.closed) return;
          if (controller.signal.aborted) {
            if (source.status === "preparing") source.status = "ready";
          } else {
            source.status =
              error instanceof DictionaryHostError &&
              error.code === "unsupported"
                ? "unsupported"
                : "error";
            source.code = (
              error instanceof DictionaryHostError ? error.code : "read-failed"
            ) as Source["code"];
          }
          await this.persist();
        })
        .finally(() => {
          if (this.preparations.get(source.installationId) === owner)
            this.preparations.delete(source.installationId);
          // A refresh may have replaced this object while its builder retired.
          if (
            !this.closed &&
            (!this.stored.sources.includes(source) ||
              controller.signal.aborted) &&
            this.schedulePreparations()
          )
            void this.persist().catch(() => undefined);
        });
      // A storage failure remains observable to waiting reads, but a detached
      // device-owned preparation must never produce an unhandled rejection.
      void owner.work.catch(() => undefined);
      this.preparationTail = owner.work;
    }
    if (scheduled) this.emit();
    return scheduled;
  }
  private async prepareIndex(source: Source, signal: AbortSignal) {
    await this.assertIdentity(source);
    const revision = source.revision;
    const area = join(this.area, "indexes", source.installationId);
    await mkdir(area, { recursive: true, mode: 0o700 });
    const destination = join(area, randomUUID() + ".index");
    try {
      const { data } = await runDictionaryHelper(
        this.executable,
        {
          operation: "build-index",
          root: this.folder(source.folderId).root,
          mdx: source.mdx.relativePath,
          destination,
        },
        signal,
      );
      alive(signal);
      if (!source.enabled || !this.stored.sources.includes(source))
        fail("cancelled");
      await this.assertIdentity(source);
      alive(signal);
      if (revision !== source.revision) fail("source-changed");
      const total =
        this.stored.sources.reduce((n, s) => n + Number(s.indexBytes), 0) -
        Number(source.indexBytes) +
        data.bytes;
      if (total > L.diskIndexBytes) fail("limit-exceeded");
      const previous = source.index,
        previousBytes = source.indexBytes;
      source.index = destination;
      source.indexBytes = String(data.bytes);
      source.status = "ready";
      source.code = undefined;
      try {
        await this.persist();
      } catch (e) {
        source.index = previous;
        source.indexBytes = previousBytes;
        source.status = "error";
        source.code = "read-failed";
        throw e;
      }
      if (previous) await rm(previous, { force: true }).catch(() => undefined);
    } catch (e) {
      await rm(destination, { force: true });
      throw e;
    }
  }
  private async rebuildIndex(source: Source, signal: AbortSignal) {
    try {
      await this.prepareIndex(source, signal);
      return;
    } catch (error) {
      if (
        !(error instanceof DictionaryHostError) ||
        error.code !== "source-changed"
      )
        throw error;
    }
    // Retry the same logical original exactly once. Do not scan for another
    // dictionary or rebind the existing grant to a different directory.
    const folder = this.folder(source.folderId);
    await this.assertFolderAccess(folder);
    const previous = source.mdx;
    const contentBytes = source.contentBytes;
    const observed = await observeFile(folder.root, previous.relativePath);
    alive(signal);
    this.invalidate(source, "source-changed");
    source.mdx = observed;
    source.contentBytes = (
      BigInt(contentBytes) -
      BigInt(previous.size) +
      BigInt(observed.size)
    ).toString();
    try {
      await this.prepareIndex(source, signal);
    } catch (error) {
      source.mdx = previous;
      source.contentBytes = contentBytes;
      throw error;
    }
  }
  private async scan(folder: Folder, requestId: string, signal: AbortSignal) {
    await this.assertFolderAccess(folder);
    this.operation = {
      requestId,
      folderId: folder.folderId,
      phase: "scanning",
      partial: false,
    };
    this.emit();
    const result = await scanDictionaryRoot(folder.root, signal);
    const pairs = pairDictionaryFiles(result.files);
    const mdxStems = new Set(
      pairs.map(({ mdx }) => mdx.relativePath.slice(0, -4).toLowerCase()),
    );
    const replacements: Source[] = [];
    this.operation.phase = "checking";
    this.emit();
    for (const pair of pairs) {
      alive(signal);
      const existing = this.stored.sources.find(
        (s) =>
          s.folderId === folder.folderId &&
          (s.mdx.fileId === pair.mdx.fileId ||
            s.mdx.relativePath === pair.mdx.relativePath),
      );
      // Same native file discovered from an overlapping root is not re-registered.
      if (
        !existing &&
        this.stored.sources.some((s) => s.mdx.fileId === pair.mdx.fileId)
      )
        continue;
      const companions = result.files.filter(
        (f) =>
          companionExtension.test(f.relativePath) &&
          isDictionaryResourceAssigned(existing?.resourceGrant, f.relativePath),
      );
      const mdds = result.files.filter(
        (f) =>
          /\.mdd$/i.test(f.relativePath) &&
          isDictionaryResourceAssigned(existing?.resourceGrant, f.relativePath),
      );
      if (mdds.length > 32) fail("limit-exceeded");
      const revision = hash(
        JSON.stringify([
          pair.mdx.identity,
          existing?.resourceGrant?.revision ?? "unconfigured",
          mdds.map((f) => f.identity),
          companions.map((f) => [f.relativePath, f.identity]),
        ]),
      );
      const source: Source = {
        ...existing,
        installationId: existing?.installationId ?? randomUUID(),
        folderId: folder.folderId,
        title: basename(pair.mdx.relativePath).slice(0, -4),
        enabled: existing?.enabled ?? false,
        order:
          existing?.order ?? this.stored.sources.length + replacements.length,
        revision,
        status: "ready",
        warnings: pair.warnings,
        contentBytes: [pair.mdx, ...pair.mdds]
          .reduce((n, f) => n + BigInt(f.size), 0n)
          .toString(),
        indexBytes:
          pair.mdx.identity === existing?.mdx.identity
            ? existing.indexBytes
            : "0",
        themeMode: existing?.themeMode ?? "app",
        mdx: pair.mdx,
        mdds,
        companions,
        resourceRoot: pair.resourceRoot,
        resourceSuggestions: undefined,
        stylesheets: pair.stylesheets.filter((path) =>
          isDictionaryResourceAssigned(
            existing?.resourceGrant,
            (pair.resourceRoot ? pair.resourceRoot + "/" : "") + path,
          ),
        ),
        index:
          pair.mdx.identity === existing?.mdx.identity
            ? existing.index
            : undefined,
      };
      {
        try {
          const { data } = await this.helper(
            {
              operation: "check",
              root: folder.root,
              mdx: pair.mdx.relativePath,
            },
            signal,
          );
          source.title =
            typeof data.title === "string" && data.title.length <= 256
              ? data.title
              : source.title;
        } catch (e) {
          if (signal.aborted) throw e;
          source.status =
            e instanceof DictionaryHostError && e.code === "unsupported"
              ? "unsupported"
              : "error";
          source.code = (
            e instanceof DictionaryHostError ? e.code : "read-failed"
          ) as Source["code"];
        }
      }
      if (
        !result.partial &&
        source.status === "ready" &&
        !source.resourceGrant &&
        !pair.warnings.includes("ambiguous-pairing")
      ) {
        const stem = pair.mdx.relativePath.slice(0, -4).toLowerCase();
        const stylesheet =
          (pair.resourceRoot ? pair.resourceRoot + "/" : "") +
          (pair.stylesheets[0] ?? "");
        const archives = pair.mdds.map((file) => file.relativePath);
        const clearArchiveSet =
          !pair.warnings.includes("incomplete-media") &&
          archives.every((path) => {
            const mdd = path.slice(0, -4).toLowerCase();
            const base = mdd.replace(/\.\d+$/, "");
            // A numbered part can also be the primary archive of an adjacent MDX.
            return (
              isDictionaryResourcePath(path) &&
              !(mdd !== stem && mdxStems.has(mdd)) &&
              !(base !== mdd && base !== stem && mdxStems.has(base))
            );
          });
        const suggestions = clearArchiveSet ? archives : [];
        if (
          stylesheet.toLowerCase() === stem + ".css" &&
          isDictionaryResourcePath(stylesheet)
        )
          suggestions.push(stylesheet);
        source.resourceSuggestions = suggestions.map((path) => ({
          kind: "file",
          path,
        }));
      }
      replacements.push(source);
    }
    await this.assertFolderAccess(folder);
    alive(signal);
    const kept = this.stored.sources.filter(
      (s) =>
        s.folderId !== folder.folderId ||
        !replacements.some((r) => r.installationId === s.installationId),
    );
    for (const old of kept.filter((s) => s.folderId === folder.folderId))
      if (
        absentFromCompletedScan(
          old.mdx.relativePath,
          result.seen,
          result.completed,
        )
      ) {
        old.status = "missing";
        old.revision = hash(old.revision + "missing");
      }
    if (kept.length + replacements.length > L.sources) fail("limit-exceeded");
    this.refs.clear();
    for (const preparation of this.preparations.values())
      if (preparation.source.folderId === folder.folderId)
        preparation.controller.abort();
    this.stored.sources = [...kept, ...replacements];
    folder.status = "ready";
    if (!result.partial) folder.lastScan = Date.now();
    this.operation = {
      requestId,
      folderId: folder.folderId,
      phase: "complete",
      partial: result.partial,
    };
    this.schedulePreparations();
    await this.persist();
    await this.cleanDerivedFiles();
  }
  async request(raw: unknown): Promise<LocalDictionaryResponse> {
    try {
      const request = (() => {
        try {
          return validateLocalDictionaryRequest(raw);
        } catch {
          return fail("invalid-request");
        }
      })();
      await this.ready;
      if (this.restoreError) fail("read-failed");
      if (request.operation === "catalog")
        return { status: "ok", data: this.snapshot() };
      if (!this.supported) fail("unsupported");
      if (request.operation === "cancel") {
        this.jobs.get(request.requestId)?.abort();
        return { status: "ok", data: null };
      }
      if (request.operation === "retire") {
        for (const c of this.jobs.values()) c.abort();
        this.refs.clear();
        this.emit();
        return { status: "ok", data: null };
      }
      if (this.jobs.size >= L.jobs) fail("limit-exceeded");
      const requestId =
        "requestId" in request ? request.requestId : randomUUID();
      if (this.jobs.has(requestId)) fail("invalid-request");
      const controller = new AbortController();
      this.jobs.set(requestId, controller);
      try {
        if (request.operation === "resources-list")
          return {
            status: "ok",
            data: await this.resourceConfiguration(request, controller.signal),
          };
        if (request.operation === "lookup" || request.operation === "document")
          return {
            status: "ok",
            data: await this.read(request, controller.signal),
          };
        const work = this.tail
          .catch(() => undefined)
          .then(() => this.mutate(request, requestId, controller.signal));
        this.tail = work;
        await work;
        return { status: "ok", data: this.snapshot() };
      } catch (e) {
        if (this.operation?.requestId === requestId) {
          this.operation.phase = controller.signal.aborted
            ? "cancelled"
            : "failed";
          this.emit();
        }
        throw e;
      } finally {
        this.jobs.delete(requestId);
      }
    } catch (e) {
      return {
        status: "error",
        code: (e instanceof DictionaryHostError
          ? e.code
          : "read-failed") as any,
      };
    }
  }
  private async mutate(
    request: LocalDictionaryRequest,
    requestId: string,
    signal: AbortSignal,
  ) {
    alive(signal);
    if (request.operation === "link" || request.operation === "reconnect") {
      const selected = await this.pick();
      alive(signal);
      if (!selected) fail("cancelled");
      const root = await realpath(selected);
      const m = await stat(root, { bigint: true });
      if (!m.isDirectory() || root.startsWith("\\\\")) fail("unsupported");
      const nativeIdentity = `${m.dev}:${m.ino}`;
      let folder =
        request.operation === "reconnect"
          ? this.folder(request.folderId)
          : this.stored.folders.find(
              (f) => f.nativeIdentity === nativeIdentity,
            );
      if (!folder) {
        if (this.stored.folders.length >= L.folders) fail("limit-exceeded");
        folder = {
          folderId: randomUUID(),
          label: basename(root).slice(0, 256),
          status: "ready",
          root,
          nativeIdentity,
        };
        this.stored.folders.push(folder);
      } else {
        folder.root = root;
        folder.nativeIdentity = nativeIdentity;
        folder.status = "ready";
        folder.label = basename(root).slice(0, 256);
      }
      await this.persist();
      await this.scan(folder, requestId, signal);
      return;
    }
    if (request.operation === "resources-assign") {
      await this.assignResources(request, signal);
      return;
    }
    if (request.operation === "refresh") {
      await this.scan(this.folder(request.folderId), requestId, signal);
      return;
    }
    if (request.operation === "unlink") {
      this.folder(request.folderId);
      const removed = this.stored.sources.filter(
        (s) => s.folderId === request.folderId,
      );
      const preparations = removed
        .map((s) => this.preparations.get(s.installationId))
        .filter((p) => p !== undefined);
      for (const p of preparations) p.controller.abort();
      this.stored.folders = this.stored.folders.filter(
        (f) => f.folderId !== request.folderId,
      );
      this.stored.sources = this.stored.sources.filter(
        (s) => s.folderId !== request.folderId,
      );
      this.refs.clear();
      this.emit();
      await this.persist();
      await Promise.allSettled(preparations.map((p) => p.work));
      for (const s of removed)
        await rm(join(this.area, "indexes", s.installationId), {
          recursive: true,
          force: true,
        });
      return;
    }
    if (request.operation === "order") {
      if (
        request.installationIds.length !== this.stored.sources.length ||
        request.installationIds.some(
          (id) => !this.stored.sources.some((s) => s.installationId === id),
        )
      )
        fail("invalid-request");
      request.installationIds.forEach((id, order) => {
        this.source(id).order = order;
      });
    } else if (request.operation === "enabled") {
      const source = this.source(request.installationId);
      source.enabled = request.enabled;
      this.refs.clear();
      this.emit();
      if (source.enabled) {
        await this.assertIdentity(source);
        // The builder performs native admission too; don't open the same file
        // once for a check and again for the automatic index.
        if (source.status !== "unsupported") source.status = "ready";
        this.schedulePreparations();
      } else {
        this.preparations.get(source.installationId)?.controller.abort();
        if (source.status === "preparing") source.status = "ready";
      }
    } else if (request.operation === "theme")
      this.source(request.installationId).themeMode = request.themeMode;
    else if (request.operation === "rebuild") {
      const source = this.source(request.installationId);
      const preparation = this.preparations.get(source.installationId);
      if (preparation) {
        preparation.controller.abort();
        await preparation.work;
      }
      this.operation = { requestId, phase: "preparing", partial: false };
      this.emit();
      const work = this.preparationTail
        .catch(() => undefined)
        .then(() => this.rebuildIndex(source, signal));
      this.preparationTail = work;
      await work;
      this.operation.phase = "complete";
      this.emit();
    } else fail("invalid-request");
    await this.persist();
  }
  private async read(
    request: Extract<
      LocalDictionaryRequest,
      { operation: "lookup" | "document" }
    >,
    signal: AbortSignal,
  ): Promise<DeviceLookupResult | DeviceDocument> {
    const source = this.source(request.installationId);
    if (!source.enabled) fail("unsupported");
    // A lookup opened during automatic preparation waits only for its own
    // source, not for every linked dictionary. Observer cancellation remains
    // independent of the device-owned builder.
    const preparation = this.preparations.get(source.installationId);
    if (preparation) await preparation.work;
    alive(signal);
    await this.assertIdentity(source);
    const revision = source.revision;
    if (source.status !== "ready") fail(source.code ?? "unsupported");
    const base = {
      root: this.folder(source.folderId).root,
      mdx: source.mdx.relativePath,
      index: source.index ?? null,
    };
    if (request.operation === "lookup") {
      const { data } = await this.helper(
        {
          ...base,
          operation: "lookup",
          query: request.query,
          offset: request.offset,
        },
        signal,
      );
      await this.assertIdentity(source);
      alive(signal);
      if (
        revision !== source.revision ||
        this.source(source.installationId) !== source
      )
        fail("source-changed");
      const ref = {
        origin: "device" as const,
        installationId: source.installationId,
      };
      if (data.status === "not-found")
        return { source: ref, status: "not-found", revision };
      const documents = data.documents.map(
        (d: { ordinal: string; headword: string }) => {
          while (this.refs.size >= L.documentRefs)
            this.refs.delete(this.refs.keys().next().value!);
          const documentId = randomUUID();
          this.refs.set(documentId, {
            source: source.installationId,
            revision,
            ordinal: d.ordinal,
          });
          return { documentId, headword: d.headword };
        },
      );
      return {
        source: ref,
        status: "found",
        revision,
        body: {
          kind: "html",
          documents,
          total: data.total,
          nextOffset: data.next_offset ?? undefined,
        },
      };
    }
    const record = this.refs.get(request.documentId);
    if (
      !record ||
      record.source !== source.installationId ||
      record.revision !== revision ||
      request.revision !== revision
    )
      fail("source-changed");
    const { data } = await this.helper(
      { ...base, operation: "document", ordinal: record.ordinal },
      signal,
    );
    await this.assertIdentity(source);
    alive(signal);
    if (
      revision !== source.revision ||
      this.source(source.installationId) !== source
    )
      fail("source-changed");
    return {
      installationId: source.installationId,
      revision,
      documentId: request.documentId,
      headword: data.headword,
      text: data.text,
      stylesheets: source.stylesheets.filter((path) =>
        isDictionaryResourceAssigned(
          source.resourceGrant,
          (source.resourceRoot ? source.resourceRoot + "/" : "") + path,
        ),
      ),
    };
  }
  /** A host-owned lease is admitted only from a current opaque record reference.
   * Theme updates use the catalog snapshot, never reopen dictionary records. */
  async authorizePresentation(
    installationId: string,
    revision: string,
    documentId: string,
  ) {
    await this.ready;
    if (!this.supported) fail("unsupported");
    const source = this.source(installationId);
    const ref = this.refs.get(documentId);
    if (
      !source.enabled ||
      source.status !== "ready" ||
      source.revision !== revision ||
      !ref ||
      ref.source !== installationId ||
      ref.revision !== revision
    )
      fail("source-changed");
    await this.assertIdentity(source);
    if (source.revision !== revision) fail("source-changed");
  }
  async verifyPresentationSource(
    installationId: string,
    revision: string,
    signal: AbortSignal,
  ) {
    await this.ready;
    const source = this.source(installationId);
    if (
      !this.supported ||
      !source.enabled ||
      source.status !== "ready" ||
      source.revision !== revision
    )
      fail("source-changed");
    alive(signal);
    await this.assertIdentity(source);
    alive(signal);
    if (source.revision !== revision || !this.stored.sources.includes(source))
      fail("source-changed");
  }
  /** Host-only logical location, not an OS locator or renderer capability. */
  presentationDirectory(installationId: string): string {
    return this.source(installationId).resourceRoot;
  }
  /** Presentation host only. No resource-path operation is exposed to renderer IPC. */
  async resource(
    installationId: string,
    revision: string,
    logical: string,
    signal: AbortSignal,
    relativeTo: "document" | "folder" = "document",
  ): Promise<Buffer> {
    if (!isDictionaryResourcePath(logical)) fail("invalid-request");
    const source = this.source(installationId);
    if (!source.enabled || revision !== source.revision) fail("source-changed");
    await this.assertIdentity(source);
    alive(signal);
    if (source.revision !== revision || !this.stored.sources.includes(source))
      fail("source-changed");
    let bytes: Buffer | undefined;
    const prefix = source.resourceRoot ? source.resourceRoot + "/" : "";
    const relativePath = relativeTo === "folder" ? logical : prefix + logical;
    // Archive names are relative to the MDX; explicit loose assignments can be
    // elsewhere in the discovery folder (e.g. ../shared/fonts).
    const archivePath =
      relativeTo === "document"
        ? logical
        : relativePath.startsWith(prefix)
          ? relativePath.slice(prefix.length)
          : undefined;
    // Explicit directories include future loose files. Never broaden discovery
    // or consult a cached payload to decide whether this path is authorized.
    if (
      isDictionaryResourceAssigned(source.resourceGrant, relativePath) &&
      !source.companions.some((f) => f.relativePath === relativePath)
    ) {
      try {
        const observed = await observeFile(
          this.folder(source.folderId).root,
          relativePath,
        );
        if (source.companions.length >= L.files) fail("limit-exceeded");
        source.companions.push(observed);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const companion = source.companions.filter(
      (f) =>
        f.relativePath === relativePath &&
        isDictionaryResourceAssigned(source.resourceGrant, f.relativePath),
    );
    if (companion.length > 1) fail("ambiguous-resource");
    if (companion.length === 1) {
      const path = await scopedFile(
        this.folder(source.folderId).root,
        companion[0].relativePath,
      );
      const max = /\.css$/i.test(path) ? L.cssBytes : L.resourceBytes;
      const fd = await open(
        path,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
      );
      try {
        if ((await fd.stat()).size > max) fail("limit-exceeded");
        const buffer = Buffer.alloc(max + 1);
        const { bytesRead } = await fd.read(buffer, 0, max + 1, 0);
        if (bytesRead > max) fail("limit-exceeded");
        bytes = buffer.subarray(0, bytesRead);
      } finally {
        await fd.close();
      }
    } else {
      for (const mdd of source.mdds.filter(
        (f) =>
          archivePath !== undefined &&
          isDictionaryResourceAssigned(source.resourceGrant, f.relativePath),
      )) {
        try {
          const result = await this.helper(
            {
              operation: "resource",
              root: this.folder(source.folderId).root,
              mdd: mdd.relativePath,
              path: archivePath,
            },
            signal,
          );
          if (bytes) fail("ambiguous-resource");
          bytes = result.bytes;
        } catch (e) {
          if (
            !(e instanceof DictionaryHostError) ||
            e.code !== "resource-missing"
          )
            throw e;
        }
      }
    }
    if (bytes && /\.spx$/i.test(relativePath)) {
      bytes =
        (
          await this.helper(
            { operation: "decode-speex", bytes: bytes.length },
            signal,
            bytes,
          )
        ).bytes ?? fail("read-failed");
    }
    await this.assertIdentity(source);
    alive(signal);
    if (revision !== source.revision || !this.stored.sources.includes(source))
      fail("source-changed");
    return bytes ?? fail("resource-missing");
  }
  resume() {
    if (!this.closed) return;
    this.closed = false;
    if (this.schedulePreparations()) void this.persist().catch(() => undefined);
  }
  async close() {
    this.closed = true;
    for (const c of this.jobs.values()) c.abort();
    for (const p of this.preparations.values()) p.controller.abort();
    this.refs.clear();
    await this.tail.catch(() => undefined);
    await this.preparationTail.catch(() => undefined);
    await Promise.allSettled([...this.helpers]);
    await this.persistTail.catch(() => undefined);
  }
}
