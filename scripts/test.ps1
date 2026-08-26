param(
    [switch]$Full
)

Write-Host "=== Running JS/Web/Mobile Fast CI Gate ==="
pnpm test:ci
if ($LASTEXITCODE -ne 0) {
    Write-Error "JS/Web/Mobile CI Gate Failed!"
    exit 1
}

Write-Host "=== Running Backend Unit Tests ==="
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4 --dist=loadfile
if ($LASTEXITCODE -ne 0) {
    Write-Error "Backend Tests Failed!"
    exit 1
}

if ($Full) {
    Write-Host "=== Running Web Smoke E2E ==="
    pnpm test:web-e2e
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Web Smoke E2E Failed!"
        exit 1
    }
}

Write-Host "All Tests Passed Successfully!"
