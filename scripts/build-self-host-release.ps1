[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [string]$Platform = "linux/amd64",
    [string]$OutputRoot = "dist/self-host",
    [switch]$WithContentOcrLocalCpu,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

if ($Version -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') {
    throw "Version must start with an alphanumeric character and contain only letters, digits, dot, underscore, or dash."
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$templateRoot = Join-Path $repoRoot "deploy/self-host"
$resolvedOutputRoot = if ([IO.Path]::IsPathRooted($OutputRoot)) {
    [IO.Path]::GetFullPath($OutputRoot)
} else {
    [IO.Path]::GetFullPath((Join-Path $repoRoot $OutputRoot))
}
$releaseName = "lumoralingo-self-host-$Version"
$releaseRoot = Join-Path $resolvedOutputRoot $releaseName
$bundlePath = Join-Path $resolvedOutputRoot "$releaseName.tar.gz"
$imagesRoot = Join-Path $releaseRoot "images"
$imageArchive = Join-Path $imagesRoot "lumoralingo-$Version.tar"
$appTag = "lumoralingo/app:$Version"
$gatewayTag = "lumoralingo/gateway:$Version"
$postgresSourceImage = "postgres:16-alpine@sha256:57c72fd2a128e416c7fcc499958864df5301e940bca0a56f58fddf30ffc07777"
$postgresSourceParts = $postgresSourceImage -split '@sha256:', 2
$postgresSourceTag = ($postgresSourceParts[0] -split ':')[-1]
$postgresTag = "lumoralingo/postgres:$postgresSourceTag-sha256-$($postgresSourceParts[1])"
$ocrEnabled = if ($WithContentOcrLocalCpu) { "true" } else { "false" }

if ((Test-Path -LiteralPath $releaseRoot) -or (Test-Path -LiteralPath $bundlePath)) {
    if (-not $Force) {
        throw "Release output already exists. Use a new immutable version or pass -Force for a local rebuild."
    }
    if (Test-Path -LiteralPath $releaseRoot) {
        Remove-Item -LiteralPath $releaseRoot -Recurse -Force
    }
    if (Test-Path -LiteralPath $bundlePath) {
        Remove-Item -LiteralPath $bundlePath -Force
    }
}

New-Item -ItemType Directory -Force -Path $imagesRoot | Out-Null

Write-Host "Building $appTag for $Platform..."
docker buildx build `
    --platform $Platform `
    --file (Join-Path $repoRoot "Dockerfile") `
    --target app `
    --tag $appTag `
    --label "org.opencontainers.image.version=$Version" `
    --build-arg "INSTALL_CONTENT_OCR_LOCAL_CPU=$ocrEnabled" `
    --load `
    $repoRoot
if ($LASTEXITCODE -ne 0) { throw "App image build failed." }

Write-Host "Building $gatewayTag for $Platform..."
docker buildx build `
    --platform $Platform `
    --file (Join-Path $repoRoot "Dockerfile") `
    --target gateway `
    --tag $gatewayTag `
    --label "org.opencontainers.image.version=$Version" `
    --load `
    $repoRoot
if ($LASTEXITCODE -ne 0) { throw "Gateway image build failed." }

Write-Host "Loading the pinned PostgreSQL runtime image for $Platform..."
docker pull --platform $Platform $postgresSourceImage
if ($LASTEXITCODE -ne 0) { throw "PostgreSQL image pull failed." }
docker tag $postgresSourceImage $postgresTag
if ($LASTEXITCODE -ne 0) { throw "PostgreSQL image tagging failed." }

Write-Host "Writing offline image archive..."
docker save --output $imageArchive $appTag $gatewayTag $postgresTag
if ($LASTEXITCODE -ne 0) { throw "Image archive creation failed." }

Copy-Item -LiteralPath (Join-Path $templateRoot "compose.yml") -Destination $releaseRoot
Copy-Item -LiteralPath (Join-Path $templateRoot "compose.https.yml") -Destination $releaseRoot
Copy-Item -LiteralPath (Join-Path $templateRoot ".env.example") -Destination $releaseRoot
Copy-Item -LiteralPath (Join-Path $templateRoot "compose.override.yml.example") -Destination $releaseRoot
Copy-Item -LiteralPath (Join-Path $templateRoot "README.md") -Destination $releaseRoot
Copy-Item -LiteralPath (Join-Path $templateRoot "scripts") -Destination $releaseRoot -Recurse
Copy-Item -LiteralPath (Join-Path $templateRoot "postgres") -Destination $releaseRoot -Recurse

$utf8NoBom = [Text.UTF8Encoding]::new($false)
$envExamplePath = Join-Path $releaseRoot ".env.example"
$envTemplate = [IO.File]::ReadAllText($envExamplePath)
$renderedEnv = $envTemplate.Replace("__RELEASE_VERSION__", $Version).Replace(
    "__POSTGRES_IMAGE__",
    $postgresTag
)
[IO.File]::WriteAllText(
    $envExamplePath,
    $renderedEnv,
    $utf8NoBom
)

Get-ChildItem -LiteralPath (Join-Path $releaseRoot "scripts") -Filter "*.sh" | ForEach-Object {
    $content = [IO.File]::ReadAllText($_.FullName).Replace("`r`n", "`n")
    [IO.File]::WriteAllText($_.FullName, $content, $utf8NoBom)
}

[IO.File]::WriteAllText(
    (Join-Path $releaseRoot "RELEASE_VERSION"),
    "$Version`n",
    $utf8NoBom
)

$relativeImageArchive = "images/lumoralingo-$Version.tar"
$imageHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $imageArchive).Hash.ToLowerInvariant()
[IO.File]::WriteAllText(
    (Join-Path $releaseRoot "SHA256SUMS"),
    "$imageHash  $relativeImageArchive`n",
    $utf8NoBom
)

Write-Host "Creating $bundlePath..."
tar -C $resolvedOutputRoot -czf $bundlePath $releaseName
if ($LASTEXITCODE -ne 0) { throw "Release archive creation failed." }

$bundleHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $bundlePath).Hash.ToLowerInvariant()
Write-Host "Release bundle: $bundlePath"
Write-Host "SHA256: $bundleHash"
