// Build the two native adapters from source. No weights, Python wheels,
// runtime downloads, CUDA SDK or redistributable BLAS DLLs in the package.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const sources = [
  // CTranslate2 v4.9.5 and its exact CPU submodule revisions (including ruy's cpuinfo).
  [
    "",
    "OpenNMT/CTranslate2",
    "9682411cc1fe1251617838ea02e70fa91112159b",
    "b4949868b5cb3e447e229eee16aa308868bcc82f40cdb458f03634dd551fd286",
  ],
  [
    "third_party/cpu_features",
    "google/cpu_features",
    "8a494eb1e158ec2050e5f699a504fbc9b896a43b",
    "9b2019dae7608630ab985129a5c3263fc788e4f82e26965a8d8c33b8c035802e",
  ],
  [
    "third_party/spdlog",
    "gabime/spdlog",
    "27cb4c76708608465c413f6d0e6b8d99a4d84302",
    "7d512b37019b61646cd6fd1e48f52a3cf3e098f36b33ba9c059fe51301ff40b3",
  ],
  [
    "third_party/ruy",
    "google/ruy",
    "922de128296c181e812eba5a1038898e04b51253",
    "82b6117fff1fe4913eb57d5f9d0361f056b8207e056def318d30b1b2b1cbab21",
  ],
  [
    "third_party/ruy/third_party/cpuinfo",
    "pytorch/cpuinfo",
    "082deffc80ce517f81dc2f3aebe6ba671fcd09c9",
    "4379348ec3127b37e854a0a66f85ea1d3c606e5f3a6dce235dc9c69ce663c026",
  ],
];

function msvc() {
  const vswhere = join(
    process.env["ProgramFiles(x86)"],
    "Microsoft Visual Studio/Installer/vswhere.exe",
  );
  const vs = execFileSync(
    vswhere,
    [
      "-latest",
      "-products",
      "*",
      "-requires",
      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
      "-property",
      "installationPath",
      "-utf8",
    ],
    { encoding: "utf8", windowsHide: true },
  ).trim();
  if (!vs) throw new Error("Missing MSVC x64 desktop toolchain");
  const vars = execFileSync(
    process.env.ComSpec,
    [
      "/d",
      "/q",
      "/c",
      'call "' +
        join(vs, "Common7/Tools/VsDevCmd.bat") +
        '" -arch=x64 -host_arch=x64 -no_logo >nul && set',
    ],
    { windowsHide: true, windowsVerbatimArguments: true, encoding: "utf8" },
  );
  const env = {};
  for (const line of vars.split(/\r?\n/)) {
    const pos = line.indexOf("=");
    if (pos > 0) env[line.slice(0, pos)] = line.slice(pos + 1);
  }
  return env;
}

async function archiveFor(cache, url, hash, suffix = ".tar.gz") {
  const archive = join(cache, hash + suffix);
  let bytes;
  if (existsSync(archive)) bytes = readFileSync(archive);
  else {
    const res = await fetch(url, {
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(90000),
    });
    if (!res.ok) throw new Error("Failed to get " + url);
    bytes = Buffer.from(await res.arrayBuffer());
  }
  if (createHash("sha256").update(bytes).digest("hex") !== hash)
    throw new Error("Invalid source archive: " + url);
  if (!existsSync(archive)) writeFileSync(archive, bytes, { flag: "wx" });
  return archive;
}

function extract(archive, dest, files = []) {
  mkdirSync(dest, { recursive: true });
  execFileSync(
    join(process.env.SystemRoot, "System32/tar.exe"),
    ["-xf", archive, "-C", dest, "--strip-components", "1", ...files],
    { windowsHide: true },
  );
}

export async function buildEngines(native, output) {
  const cache = join(import.meta.dirname, "../../../.tmp/podcast-native");
  const source = join(cache, "src");
  const build = join(cache, "build");
  // Only the hash-verified archives are reused. Never execute cached build scripts.
  rmSync(source, { recursive: true, force: true });
  rmSync(build, { recursive: true, force: true });
  mkdirSync(cache, { recursive: true });
  for (const [dir, repo, revision, hash] of sources) {
    const archive = await archiveFor(
      cache,
      "https://codeload.github.com/" + repo + "/tar.gz/" + revision,
      hash,
    );
    extract(archive, join(source, dir));
  }
  // Microsoft's Node package includes postinstall scripts, accelerators and
  // other platforms. Stage only its Windows CPU binding and CommonJS runtime;
  // never run the installer or download any executable code at app runtime.
  const ortBin = "package/bin/napi-v6/win32/x64/";
  for (const [name, hash, files] of [
    [
      "onnxruntime-node",
      "d7a3de2b1bba92614abc74af909cc0ba4f4dd5347735418794edeb58cfef2d22",
      [
        "package/dist/*.js",
        ortBin + "onnxruntime_binding.node",
        ortBin + "onnxruntime.dll",
      ],
    ],
    [
      "onnxruntime-common",
      "967acac0c2a22122461e526aeda07305da7289d94f276920d8a6919483f07bfc",
      ["package/dist/cjs/*.js", "package/dist/cjs/package.json"],
    ],
  ]) {
    const archive = await archiveFor(
      cache,
      "https://registry.npmjs.org/" + name + "/-/" + name + "-1.31.1.tgz",
      hash,
    );
    extract(archive, join(output, "node_modules", name), [
      "package/package.json",
      ...files,
    ]);
  }
  const options = {
    cwd: cache,
    env: msvc(),
    stdio: "inherit",
    windowsHide: true,
  };
  execFileSync(
    "cmake",
    [
      "-G",
      "Ninja",
      "-S",
      join(native, "whisper"),
      "-B",
      build,
      "-DCT2_SOURCE=" + source,
      "-DCMAKE_BUILD_TYPE=Release",
      "-DCMAKE_POLICY_VERSION_MINIMUM=3.5",
    ],
    options,
  );
  execFileSync(
    "cmake",
    ["--build", build, "--target", "podcast-whisper", "--parallel", "5"],
    options,
  );
  execFileSync(
    "rustc",
    [
      "+1.98.1",
      "--edition=2021",
      "--crate-type",
      "cdylib",
      "-O",
      join(native, "aligner/align.rs"),
      "-o",
      join(build, "qwen-aligner.dll"),
    ],
    options,
  );
  for (const file of ["podcast-whisper.dll", "qwen-aligner.dll"])
    copyFileSync(join(build, file), join(output, file));

  const licenses = join(output, "licenses");
  mkdirSync(licenses, { recursive: true });
  copyFileSync(
    await archiveFor(
      cache,
      "https://raw.githubusercontent.com/microsoft/onnxruntime/v1.31.1/ThirdPartyNotices.txt",
      "143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3",
      ".txt",
    ),
    join(licenses, "onnxruntime-notices.txt"),
  );
  for (const [dir, repo] of sources)
    copyFileSync(
      join(source, dir, "LICENSE"),
      join(licenses, repo.split("/")[1] + ".txt"),
    );
  copyFileSync(
    join(source, "third_party/ruy/third_party/cpuinfo/deps/clog/LICENSE"),
    join(licenses, "clog.txt"),
  );
  copyFileSync(
    join(
      source,
      "third_party/spdlog/include/spdlog/fmt/bundled/fmt.license.rst",
    ),
    join(licenses, "fmt.txt"),
  );
  const avx = readFileSync(join(source, "third_party/avx_mathfun.h"), "utf8");
  writeFileSync(
    join(licenses, "avx_mathfun.txt"),
    avx.slice(0, avx.indexOf("*/") + 2),
  );
}
