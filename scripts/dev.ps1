param(
    [switch]$Https
)

Write-Host "Starting NoQuitLingo Server..."
if ($Https) {
    $env:USE_HTTPS = "true"
    Write-Host "Mode: HTTPS Enabled" -ForegroundColor Green
} else {
    $env:USE_HTTPS = "false"
    Write-Host "Mode: HTTP (Default)" -ForegroundColor Cyan
}

$backendArgs = @(
    "run",
    "python",
    "scripts/dev_backend.py",
    "--host",
    "0.0.0.0",
    "--port",
    "8000"
)

if ($Https) {
    Write-Host "Access via: https://192.168.0.100:8000"
    Write-Host "Note: Accept the security warning in your browser"
    $backendArgs += "--https"
} else {
    Write-Host "For mobile voice, generate cert: uv run python scripts/generate_cert.py"
    Write-Host "To enable HTTPS: ./scripts/dev.ps1 -Https"
}

uv @backendArgs
