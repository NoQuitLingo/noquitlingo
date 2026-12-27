import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { runDesktopRoutePerformanceProbe } from "./route-performance-probe-lib.mjs";

function outputPathFor(name) {
  const configured = process.env.NOQUITLINGO_PERF_OUTPUT?.trim();
  if (configured) return resolve(configured);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safeName = name.replace(/[^A-Za-z0-9_-]+/g, "-");
  return resolve(
    tmpdir(),
    `noquitlingo-route-perf-${safeName}-${timestamp}.json`,
  );
}

function formatRequestUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return `${url.origin}${url.pathname}${url.search}`;
  } catch {
    return rawUrl;
  }
}

function printReport(report) {
  for (const measurement of report.measurements) {
    const budget =
      measurement.budgetMs === null
        ? "no budget"
        : `budget=${measurement.budgetMs}ms ${measurement.withinBudget ? "PASS" : "FAIL"}`;
    console.log(
      `[route-perf] ${measurement.name}: min=${measurement.summary.minMs}ms p50=${measurement.summary.p50Ms}ms p95=${measurement.summary.p95Ms}ms max=${measurement.summary.maxMs}ms (${budget})`,
    );

    for (const run of measurement.runs) {
      console.log(
        `[route-perf] ${measurement.name} run=${run.run} visible_ms=${run.durationMs}`,
      );
      const slowRequests = [...run.requests]
        .sort((left, right) => right.observedMs - left.observedMs)
        .slice(0, 8);
      for (const request of slowRequests) {
        const flags = [
          request.preexisting ? "preexisting" : null,
          request.pending ? "pending" : null,
        ]
          .filter(Boolean)
          .join(",");
        console.log(
          `[route-perf]   ${request.method} ${formatRequestUrl(request.url)} observed=${request.observedMs}ms status=${request.status ?? "pending"}${flags ? ` ${flags}` : ""}`,
        );
      }
    }
  }
}

async function main() {
  const scenarioPath = process.argv[2];
  if (!scenarioPath) {
    throw new Error(
      "Usage: node scripts/route-performance-probe.mjs <scenario.mjs>",
    );
  }

  const scenarioModule = await import(
    pathToFileURL(resolve(scenarioPath)).href
  );
  const scenario = scenarioModule.default;
  const report = await runDesktopRoutePerformanceProbe(scenario);
  const outputPath = outputPathFor(report.name);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, JSON.stringify(report, null, 2), "utf8");

  printReport(report);
  console.log(`[route-perf] report=${outputPath}`);
  if (!report.passed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
