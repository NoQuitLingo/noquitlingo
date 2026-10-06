/** Import-only native boundary for Vitest. File behavior belongs to explicit
 * per-test adapters or device qualification; an absent adapter must fail. */
const unavailable = (): never => {
  throw new Error("Native file adapter unavailable in this test");
};

export const FileMode = {
  ReadOnly: "r",
  WriteOnly: "w",
  ReadWrite: "rw",
  Append: "wa",
  WriteTruncate: "wt",
} as const;

export class File {
  readonly uri: string;
  constructor(...parts: Array<string | { uri: string }>) {
    this.uri = parts
      .map((part) => (typeof part === "string" ? part : part.uri))
      .join("/");
  }
  get exists(): boolean {
    return unavailable();
  }
  create = unavailable;
  delete = unavailable;
  open = unavailable;
  text = unavailable;
  bytes = unavailable;
  static downloadFileAsync = unavailable;
}

export class Directory {
  readonly uri: string;
  constructor(...parts: Array<string | { uri: string }>) {
    this.uri = parts
      .map((part) => (typeof part === "string" ? part : part.uri))
      .join("/");
  }
  create = unavailable;
  list = unavailable;
  delete = unavailable;
}

export const Paths = {
  cache: new Directory("file:///test-cache"),
  document: new Directory("file:///test-documents"),
};
