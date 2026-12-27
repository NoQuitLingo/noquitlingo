import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const statuses = ["Issue", "No issue", "Pending", "Not applicable"];
const allowedEvidence = [
  ".txt",
  ".json",
  ".jsonl",
  ".md",
  ".png",
  ".jpg",
  ".jpeg",
  ".pdf",
];

function validateLinks(links, kind, output, caseNumber) {
  if (!Array.isArray(links)) {
    throw new Error(`Row ${caseNumber} ${kind} must be an array.`);
  }
  const suffixes = kind === "clips" ? [".mp4"] : allowedEvidence;
  return links.map((link) => {
    const { label, file } = link ?? {};
    const segments = typeof file === "string" ? file.split("/") : [];
    const invalidSegment = segments.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        /[\\:\u0000-\u001f]/u.test(part),
    );
    if (
      typeof label !== "string" ||
      !label.trim() ||
      segments.length < 2 ||
      segments[0] !== kind ||
      invalidSegment ||
      !suffixes.some((suffix) => file.toLowerCase().endsWith(suffix))
    ) {
      throw new Error(
        `Row ${caseNumber} needs a label and a local ${kind}/ file of a supported type.`,
      );
    }
    const path = join(output, ...segments);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Row ${caseNumber} references a missing file: ${file}`);
    }
    const location = relative(output, realpathSync(path));
    if (
      location === ".." ||
      location.startsWith(`..${sep}`) ||
      isAbsolute(location)
    ) {
      throw new Error(
        `Row ${caseNumber} references a file outside the export: ${file}`,
      );
    }
    return { label: label.trim(), file };
  });
}

function readReport(output) {
  const json = readFileSync(join(output, "review-cases.json"), "utf8").replace(
    /^\uFEFF/u,
    "",
  );
  const input = JSON.parse(json);
  const rows = Array.isArray(input) ? input : input?.cases;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(
      'review-cases.json must contain a nonempty QA row array or an object with a nonempty "cases" array.',
    );
  }

  const locale = input.locale === undefined ? "en-US" : input.locale;
  const catalogs = JSON.parse(
    readFileSync(new URL("labels.json", import.meta.url), "utf8"),
  );
  if (typeof locale !== "string" || !Object.hasOwn(catalogs, locale)) {
    throw new Error(
      `review-cases.json locale must be one of ${Object.keys(catalogs).join(", ")}.`,
    );
  }

  const cases = rows.map((row, index) => {
    const caseNumber = index + 1;
    const status = row?.status;
    if (!statuses.includes(status)) {
      throw new Error(
        `Row ${caseNumber} status must be one of ${statuses.join(", ")}.`,
      );
    }
    const fields = {};
    for (const field of ["id", "title", "result"]) {
      const value = row[field];
      if (typeof value !== "string" || !value.trim()) {
        throw new Error(`Row ${caseNumber} requires ${field}.`);
      }
      fields[field] = value.trim();
    }
    return {
      status,
      ...fields,
      clips: validateLinks(row.clips ?? [], "clips", output, caseNumber),
      evidence: validateLinks(
        row.evidence ?? [],
        "evidence",
        output,
        caseNumber,
      ),
    };
  });
  return { locale, ...catalogs[locale], cases };
}

function compileTable(output, report) {
  const compilerFolder = join(
    process.env.WINDIR ?? "C:\\Windows",
    "Microsoft.NET",
    "Framework",
    "v4.0.30319",
  );
  const compiler = join(compilerFolder, "csc.exe");
  const wpf = join(compilerFolder, "WPF");
  const references = [
    ...[
      "WindowsBase",
      "PresentationCore",
      "PresentationFramework",
      "UIAutomationTypes",
    ].map((name) => join(wpf, `${name}.dll`)),
    join(compilerFolder, "System.Xaml.dll"),
    join(compilerFolder, "System.Web.Extensions.dll"),
  ];
  if (![compiler, ...references].every(existsSync)) {
    throw new Error(
      "The .NET Framework 4.x C# compiler and WPF assemblies are required.",
    );
  }

  const name = "Open-Electron-QA.exe";
  const target = join(output, name);
  const staging = mkdtempSync(join(output, ".review-table-"));
  try {
    writeFileSync(join(staging, "report.json"), JSON.stringify(report), "utf8");
    execFileSync(
      compiler,
      [
        "/nologo",
        "/target:winexe",
        "/platform:anycpu",
        "/codepage:65001",
        "/optimize+",
        `/out:${name}`,
        "/resource:report.json,qa-report",
        ...references.map((file) => `/reference:${file}`),
        fileURLToPath(new URL("ReviewTable.cs", import.meta.url)),
      ],
      { cwd: staging, stdio: "inherit", windowsHide: true },
    );
    try {
      renameSync(join(staging, name), target);
    } catch (error) {
      if (
        ["EACCES", "EBUSY", "EPERM"].includes(error.code) &&
        existsSync(target)
      ) {
        throw new Error(
          `Could not replace ${target}. Close any open copy of the review table and retry.`,
        );
      }
      throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return target;
}

function main(args) {
  if (args.length !== 1 || args[0] === "--help") {
    console.log(
      "Usage: pnpm --filter @noquitlingo/desktop record:review-table <export-dir>",
    );
    console.log(
      "The export directory must contain review-cases.json and its linked media and evidence.",
    );
    console.log(
      'Provide a row array for English, or an object with "cases" and "locale" ("en-US" or "zh-CN").',
    );
    process.exitCode = args[0] === "--help" ? 0 : 1;
    return;
  }
  if (process.platform !== "win32") {
    throw new Error("Build the Windows QA review table on Windows.");
  }
  const output = realpathSync(
    resolve(process.env.INIT_CWD || process.cwd(), args[0]),
  );
  const report = readReport(output);
  const target = compileTable(output, report);
  const clips = new Set(
    report.cases.flatMap((row) => row.clips.map(({ file }) => file)),
  );
  console.log(
    `Built ${target} (${report.cases.length} rows, ${clips.size} clips, ${report.locale})`,
  );
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
