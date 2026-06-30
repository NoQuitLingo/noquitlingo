param(
    [string]$ContentRoot = "$env:TEMP\lumoralingo-mobile-e2e-content",
    [switch]$NoForce
)

$ErrorActionPreference = "Stop"

$resolvedContentRoot = [System.IO.Path]::GetFullPath($ContentRoot)
$env:CONTENT_ROOT = $resolvedContentRoot

$seedArgs = @("run", "python", "scripts/seed_mobile_e2e_content.py", "--content-root", $resolvedContentRoot)
if (-not $NoForce) {
    $seedArgs += "--force"
}

uv @seedArgs
uv run python scripts/rebuild_content_index.py --scope all

"Prepared mobile real-content E2E fixtures."
"CONTENT_ROOT=$resolvedContentRoot"
"This command rebuilt the shared content index for that CONTENT_ROOT."
"Start or restart the backend with the same CONTENT_ROOT before running pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-content."
