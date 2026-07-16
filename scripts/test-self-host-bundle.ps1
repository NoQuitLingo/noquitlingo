[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$BundlePath,

    [string]$UpdateBundlePath,

    [ValidateSet("linux/amd64", "linux/arm64")]
    [string]$Platform = "linux/amd64",

    [switch]$FreshInstallOnly,

    [string]$DockerImage = "docker:27-dind"
)

$ErrorActionPreference = "Stop"
$resolvedBundle = (Resolve-Path -LiteralPath $BundlePath).Path
$artifactRoot = Split-Path -Parent $resolvedBundle
$bundleName = Split-Path -Leaf $resolvedBundle
$checksumPath = "$resolvedBundle.sha256"
$updateBundleName = ""
if ($UpdateBundlePath) {
    $resolvedUpdateBundle = (Resolve-Path -LiteralPath $UpdateBundlePath).Path
    if ((Split-Path -Parent $resolvedUpdateBundle) -ne $artifactRoot) {
        throw "BundlePath and UpdateBundlePath must use the same artifact directory."
    }
    $updateBundleName = Split-Path -Leaf $resolvedUpdateBundle
    foreach ($required in @($resolvedUpdateBundle, "$resolvedUpdateBundle.sha256")) {
        if (-not (Test-Path -LiteralPath $required)) {
            throw "Required update smoke artifact is missing: $required"
        }
    }
}
if ($FreshInstallOnly -and $UpdateBundlePath) {
    throw "FreshInstallOnly cannot be combined with UpdateBundlePath."
}
if ($Platform -eq "linux/amd64" -and -not $UpdateBundlePath -and -not $FreshInstallOnly) {
    throw "amd64 lifecycle smoke requires UpdateBundlePath; use FreshInstallOnly for an explicit install-only smoke."
}
foreach ($required in @(
    $checksumPath,
    (Join-Path $artifactRoot "lumora"),
    (Join-Path $artifactRoot "lumora.env.example")
)) {
    if (-not (Test-Path -LiteralPath $required)) {
        throw "Required smoke artifact is missing: $required"
    }
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$innerScript = Join-Path $repoRoot "scripts/self_host_bundle_smoke.sh"
$containerName = "lumora-self-host-smoke-$([Guid]::NewGuid().ToString('N').Substring(0, 10))"
$clientName = "$containerName-client"

try {
    docker run --privileged -d `
        --platform linux/amd64 `
        --name $containerName `
        -v "${artifactRoot}:/artifacts:ro" `
        -v "${innerScript}:/smoke.sh:ro" `
        $DockerImage | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Unable to start Docker-in-Docker smoke host." }

    $ready = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        docker exec $containerName docker info *> $null
        if ($LASTEXITCODE -eq 0) {
            $ready = $true
            break
        }
        Start-Sleep -Seconds 2
    }
    if (-not $ready) { throw "Docker-in-Docker smoke host did not become ready." }

    if ($Platform -eq "linux/arm64") {
        docker exec $containerName docker run -d `
            --name $clientName `
            --platform linux/arm64 `
            --network host `
            -v /var/run/docker.sock:/var/run/docker.sock `
            -v /artifacts:/artifacts:ro `
            -v /smoke.sh:/smoke.sh:ro `
            -v /opt/lumoralingo-smoke:/opt/lumoralingo-smoke `
            docker:27-cli tail -f /dev/null | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Unable to start the arm64 smoke client." }
    }

    $toolsReady = $false
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
        if ($Platform -eq "linux/arm64") {
            docker exec $containerName docker exec $clientName apk add --no-cache bash coreutils curl gzip openssl tar
        } else {
            docker exec $containerName apk add --no-cache bash coreutils curl gzip openssl tar
        }
        if ($LASTEXITCODE -eq 0) {
            $toolsReady = $true
            break
        }
        Start-Sleep -Seconds 5
    }
    if (-not $toolsReady) { throw "Unable to install smoke-host runtime tools." }

    if ($Platform -eq "linux/arm64") {
        docker exec $containerName docker exec $clientName bash /smoke.sh /artifacts $bundleName $Platform $updateBundleName
    } else {
        docker exec $containerName bash /smoke.sh /artifacts $bundleName $Platform $updateBundleName
    }
    if ($LASTEXITCODE -ne 0) { throw "Self-host Bundle smoke failed." }
} catch {
    $failure = $_
    docker logs --tail 100 $containerName 2>&1 | ForEach-Object { [Console]::Error.WriteLine($_) }
    throw $failure
} finally {
    docker exec $containerName docker rm -f $clientName *> $null
    docker rm -f $containerName *> $null
}
