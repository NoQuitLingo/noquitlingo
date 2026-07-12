import assert from "node:assert/strict";

const UNSAFE_SANDBOX_SWITCHES = new Set([
  "--no-sandbox",
  "--disable-seccomp-filter-sandbox",
  "--disable-namespace-sandbox",
]);

function commandLineText(processSnapshot) {
  return Array.isArray(processSnapshot?.cmdline)
    ? processSnapshot.cmdline.join(" ")
    : String(processSnapshot?.cmdline || "");
}

function parseStatusInteger(status, name) {
  const raw = status?.[name];
  assert(raw != null, `Renderer /proc status is missing ${name}`);
  const parsed = Number.parseInt(String(raw).trim().split(/\s+/)[0], 10);
  assert(Number.isFinite(parsed), `Renderer ${name} is not numeric: ${raw}`);
  return parsed;
}

function assertNoEffectiveCapabilities(value) {
  assert(value, "Renderer /proc status is missing CapEff");
  let capabilities;
  try {
    capabilities = BigInt(`0x${String(value).trim()}`);
  } catch {
    throw new Error(`Renderer CapEff is not hexadecimal: ${value}`);
  }
  assert.equal(capabilities, 0n, `Renderer must have no effective capabilities: ${value}`);
}

export function verifyLinuxSandboxRuntimeReport(report) {
  assert.equal(report?.schemaVersion, 1, "Unsupported sandbox runtime report");
  assert.equal(report?.platform, "linux", "Sandbox report must come from Linux");
  assert(report.main, "Sandbox report is missing the Electron main process");
  assert(report.renderer, "Sandbox report is missing the renderer process");
  assert(
    Number.isInteger(report.renderer.pid) && report.renderer.pid > 0,
    "Renderer PID must be a positive integer",
  );

  const rendererCommandLine = commandLineText(report.renderer);
  assert(
    /(?:^|\s)--type=renderer(?:\s|$)/.test(rendererCommandLine),
    "The inspected process must be a Chromium renderer",
  );
  const allCommandLines = `${commandLineText(report.main)} ${rendererCommandLine}`;
  for (const switchName of UNSAFE_SANDBOX_SWITCHES) {
    const escaped = switchName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert(
      !new RegExp(`(?:^|\\s)${escaped}(?:=|\\s|$)`).test(allCommandLines),
      `Unsafe Chromium sandbox switch detected: ${switchName}`,
    );
  }

  assert.equal(
    parseStatusInteger(report.renderer.status, "NoNewPrivs"),
    1,
    "Renderer must run with NoNewPrivs=1",
  );
  assert.equal(
    parseStatusInteger(report.renderer.status, "Seccomp"),
    2,
    "Renderer must run in seccomp filter mode",
  );
  assert(
    parseStatusInteger(report.renderer.status, "Seccomp_filters") >= 1,
    "Renderer must have at least one seccomp filter",
  );
  assertNoEffectiveCapabilities(report.renderer.status?.CapEff);

  const mainPidNamespace = report.main.namespaces?.pid;
  const rendererPidNamespace = report.renderer.namespaces?.pid;
  assert(mainPidNamespace && rendererPidNamespace, "PID namespace evidence is missing");
  assert.notEqual(
    rendererPidNamespace,
    mainPidNamespace,
    "Renderer must be isolated from the Electron main PID namespace",
  );

  const mainUserNamespace = report.main.namespaces?.user;
  const rendererUserNamespace = report.renderer.namespaces?.user;
  assert(mainUserNamespace && rendererUserNamespace, "User namespace evidence is missing");

  assert(
    String(report.renderer.uidMap || "").trim(),
    "Renderer uid_map evidence is missing",
  );
  assert(
    String(report.renderer.gidMap || "").trim(),
    "Renderer gid_map evidence is missing",
  );

  return {
    rendererPid: report.renderer.pid,
    noNewPrivs: 1,
    seccomp: 2,
    seccompFilters: parseStatusInteger(
      report.renderer.status,
      "Seccomp_filters",
    ),
    sandboxMode:
      rendererUserNamespace === mainUserNamespace
        ? "pid-namespace"
        : "user-namespace",
    pidNamespace: rendererPidNamespace,
    userNamespace: rendererUserNamespace,
  };
}
