param(
    [switch]$Https
)

Write-Host "Starting LumoraLingo Server..."
if ($Https) {
    $env:USE_HTTPS = "true"
    Write-Host "Mode: HTTPS Enabled" -ForegroundColor Green
} else {
    $env:USE_HTTPS = "false"
    Write-Host "Mode: HTTP (Default)" -ForegroundColor Cyan
}

$uvicornArgs = @(
    "run",
    "uvicorn",
    "app.main:app",
    "--host",
    "0.0.0.0",
    "--port",
    "8000",
    "--reload",
    "--reload-dir",
    "app",
    "--reload-exclude",
    ".git",
    "--reload-exclude",
    "__pycache__",
    "--reload-exclude",
    "node_modules",
    "--timeout-keep-alive",
    "120"
)

if ($Https) {
    if ((Test-Path -LiteralPath "key.pem") -and (Test-Path -LiteralPath "cert.pem")) {
        Write-Host "Access via: https://192.168.0.100:8000"
        Write-Host "Note: Accept the security warning in your browser"
        $uvicornArgs += @("--ssl-keyfile", "key.pem", "--ssl-certfile", "cert.pem")
    } else {
        Write-Warning "HTTPS requested but certificates (key.pem/cert.pem) not found. Starting HTTP."
    }
} else {
    Write-Host "For mobile voice, generate cert: uv run python scripts/generate_cert.py"
    Write-Host "To enable HTTPS: ./scripts/dev.ps1 -Https"
}

uv @uvicornArgs
