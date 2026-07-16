[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [ValidateSet("linux/amd64", "linux/arm64")]
    [string]$Platform = "linux/amd64",

    [string]$OutputRoot = "dist/self-host",

    [string]$PreviousManifest,

    [switch]$InitialBaseline,

    [switch]$AllowDirty,

    [switch]$Force
)

$ErrorActionPreference = "Stop"

if ($Version -notmatch '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$') {
    throw "Version must be SemVer with a v prefix, for example v0.2.0 or v0.2.0-rc.1."
}
if ($InitialBaseline -and $PreviousManifest) {
    throw "Use either -InitialBaseline or -PreviousManifest, not both."
}
if (-not $InitialBaseline -and -not $PreviousManifest) {
    throw "A formal Release requires -PreviousManifest or -InitialBaseline."
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$templateRoot = Join-Path $repoRoot "deploy/self-host"
$resolvedOutputRoot = if ([IO.Path]::IsPathRooted($OutputRoot)) {
    [IO.Path]::GetFullPath($OutputRoot)
} else {
    [IO.Path]::GetFullPath((Join-Path $repoRoot $OutputRoot))
}

if (-not $AllowDirty) {
    $dirty = @(git -C $repoRoot status --porcelain --untracked-files=normal)
    if ($LASTEXITCODE -ne 0) { throw "Unable to inspect Git worktree." }
    if ($dirty.Count -gt 0) {
        throw "Formal Self-host Release builds require a clean Git worktree."
    }
}

$sourceCommit = (git -C $repoRoot rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $sourceCommit -notmatch '^[0-9a-f]{40}$') {
    throw "Unable to resolve an exact Git source commit."
}

$headOutput = @(uv run alembic heads)
if ($LASTEXITCODE -ne 0) { throw "Unable to resolve Alembic head." }
$headMatches = @($headOutput | ForEach-Object {
    if ($_ -match '^([0-9A-Za-z_]+)\s+\(head\)') { $Matches[1] }
})
if ($headMatches.Count -ne 1) {
    throw "Self-host Releases require exactly one Alembic head."
}
$alembicRevision = $headMatches[0]

if ($PreviousManifest) {
    $resolvedPreviousManifest = (Resolve-Path -LiteralPath $PreviousManifest).Path
    $previous = Get-Content -LiteralPath $resolvedPreviousManifest -Raw | ConvertFrom-Json
    if ($previous.manifest_version -ne 1 -or $previous.runtime_contract -ne "self-host-v2") {
        throw "Previous manifest uses an unsupported contract."
    }
    $previousRevision = [string]$previous.database.alembic_revision
    if ($previousRevision -ne $alembicRevision) {
        $gate = Join-Path $repoRoot "scripts/self_host_migration_gate.py"
        if (-not (Test-Path -LiteralPath $gate)) {
            throw "Migration gate is missing: $gate"
        }
        uv run python $gate --from-revision $previousRevision --to-revision $alembicRevision
        if ($LASTEXITCODE -ne 0) { throw "Self-host migration round-trip gate failed." }
    }
}

$arch = if ($Platform -eq "linux/amd64") { "amd64" } else { "arm64" }
$platformName = $Platform.Replace("/", "-")
$releaseName = "lumoralingo-self-host-$Version-$platformName"
$releaseRoot = Join-Path $resolvedOutputRoot $releaseName
$bundlePath = Join-Path $resolvedOutputRoot "$releaseName.tar.gz"
$bundleChecksumPath = "$bundlePath.sha256"
$imagesRoot = Join-Path $releaseRoot "images"
$imageArchiveName = "lumoralingo-$Version-$platformName.tar"
$imageArchive = Join-Path $imagesRoot $imageArchiveName
$appTag = "lumoralingo/app:$Version-$arch"
$gatewayTag = "lumoralingo/gateway:$Version-$arch"
$postgresSourceImage = @{
    "linux/amd64" = "postgres:16-alpine@sha256:6dfa5b099f5fa9290aa16eb857abee8176e4d150156916745fed867335fa93fa"
    "linux/arm64" = "postgres:16-alpine@sha256:a0e2f138c3483cb0c8a3dab36dce43eadf0224e93d0cf7115f24d8aa305ea33b"
}[$Platform]
$postgresDigest = ($postgresSourceImage -split '@sha256:', 2)[1]
$postgresTag = "lumoralingo/postgres:16-alpine-sha256-$($postgresDigest.Substring(0, 16))-$arch"

foreach ($path in @($releaseRoot, $bundlePath, $bundleChecksumPath)) {
    if (Test-Path -LiteralPath $path) {
        if (-not $Force) {
            throw "Release output already exists: $path"
        }
        Remove-Item -LiteralPath $path -Recurse -Force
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
    --label "org.opencontainers.image.revision=$sourceCommit" `
    --build-arg "INSTALL_CONTENT_OCR_LOCAL_CPU=false" `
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
    --label "org.opencontainers.image.revision=$sourceCommit" `
    --load `
    $repoRoot
if ($LASTEXITCODE -ne 0) { throw "Gateway image build failed." }

Write-Host "Loading the pinned PostgreSQL runtime for $Platform..."
docker pull --platform $Platform $postgresSourceImage
if ($LASTEXITCODE -ne 0) { throw "PostgreSQL image pull failed." }
docker tag $postgresSourceImage $postgresTag
if ($LASTEXITCODE -ne 0) { throw "PostgreSQL image tagging failed." }

$appImageId = (docker image inspect --format '{{.Id}}' $appTag).Trim()
if ($LASTEXITCODE -ne 0) { throw "Unable to inspect App image identity." }
$gatewayImageId = (docker image inspect --format '{{.Id}}' $gatewayTag).Trim()
if ($LASTEXITCODE -ne 0) { throw "Unable to inspect Gateway image identity." }
$postgresImageId = (docker image inspect --format '{{.Id}}' $postgresTag).Trim()
if ($LASTEXITCODE -ne 0) { throw "Unable to inspect PostgreSQL image identity." }

Write-Host "Writing offline image archive..."
docker save --output $imageArchive $appTag $gatewayTag $postgresTag
if ($LASTEXITCODE -ne 0) { throw "Image archive creation failed." }

foreach ($name in @("compose.yml", "compose.https.yml", "compose.override.yml.example", "README.md", "lumora")) {
    Copy-Item -LiteralPath (Join-Path $templateRoot $name) -Destination $releaseRoot
}
foreach ($name in @("scripts", "gateway", "postgres")) {
    Copy-Item -LiteralPath (Join-Path $templateRoot $name) -Destination $releaseRoot -Recurse
}
Copy-Item -LiteralPath (Join-Path $repoRoot "LICENSE") -Destination $releaseRoot

$utf8NoBom = [Text.UTF8Encoding]::new($false)
$createdAt = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")
$manifest = [ordered]@{
    manifest_version = 1
    runtime_contract = "self-host-v2"
    release = [ordered]@{
        version = $Version
        source_commit = $sourceCommit
        created_at = $createdAt
        platform = $Platform
    }
    images = [ordered]@{
        app = [ordered]@{ ref = $appTag; image_id = $appImageId }
        gateway = [ordered]@{ ref = $gatewayTag; image_id = $gatewayImageId }
        postgres = [ordered]@{ ref = $postgresTag; image_id = $postgresImageId; major = 16 }
    }
    database = [ordered]@{ alembic_revision = $alembicRevision }
}
[IO.File]::WriteAllText(
    (Join-Path $releaseRoot "release-manifest.json"),
    (($manifest | ConvertTo-Json -Depth 8) + "`n"),
    $utf8NoBom
)

$bootstrap = @(
    "RUNTIME_CONTRACT=self-host-v2"
    "RELEASE_VERSION=$Version"
    "RELEASE_PLATFORM=$Platform"
    "APP_IMAGE_REF=$appTag"
    "APP_IMAGE_ID=$appImageId"
    "GATEWAY_IMAGE_REF=$gatewayTag"
    "GATEWAY_IMAGE_ID=$gatewayImageId"
    "DEFAULT_POSTGRES_IMAGE=$postgresTag"
    "DEFAULT_POSTGRES_IMAGE_ID=$postgresImageId"
    "POSTGRES_MAJOR=16"
    "ALEMBIC_REVISION=$alembicRevision"
    "IMAGE_ARCHIVE=images/$imageArchiveName"
) -join "`n"
[IO.File]::WriteAllText(
    (Join-Path $releaseRoot "release-bootstrap.env"),
    "$bootstrap`n",
    $utf8NoBom
)

Get-ChildItem -LiteralPath $releaseRoot -Recurse -File | Where-Object {
    $_.Extension -eq ".sh" -or $_.Name -eq "lumora"
} | ForEach-Object {
    $content = [IO.File]::ReadAllText($_.FullName).Replace("`r`n", "`n")
    [IO.File]::WriteAllText($_.FullName, $content, $utf8NoBom)
}

$checksumLines = Get-ChildItem -LiteralPath $releaseRoot -Recurse -File | Where-Object {
    $_.Name -ne "SHA256SUMS"
} | Sort-Object FullName | ForEach-Object {
    $relative = [IO.Path]::GetRelativePath($releaseRoot, $_.FullName).Replace("\", "/")
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant()
    "$hash  $relative"
}
[IO.File]::WriteAllText(
    (Join-Path $releaseRoot "SHA256SUMS"),
    (($checksumLines -join "`n") + "`n"),
    $utf8NoBom
)

New-Item -ItemType Directory -Force -Path $resolvedOutputRoot | Out-Null
Write-Host "Creating $bundlePath..."
tar -C $resolvedOutputRoot -czf $bundlePath $releaseName
if ($LASTEXITCODE -ne 0) { throw "Release archive creation failed." }
$bundleHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $bundlePath).Hash.ToLowerInvariant()
[IO.File]::WriteAllText(
    $bundleChecksumPath,
    "$bundleHash  $([IO.Path]::GetFileName($bundlePath))`n",
    $utf8NoBom
)

$standaloneCli = Join-Path $resolvedOutputRoot "lumora"
Copy-Item -LiteralPath (Join-Path $templateRoot "lumora") -Destination $standaloneCli -Force
$standaloneContent = [IO.File]::ReadAllText($standaloneCli).Replace("`r`n", "`n")
[IO.File]::WriteAllText($standaloneCli, $standaloneContent, $utf8NoBom)
$cliHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $standaloneCli).Hash.ToLowerInvariant()
[IO.File]::WriteAllText(
    (Join-Path $resolvedOutputRoot "lumora.sha256"),
    "$cliHash  lumora`n",
    $utf8NoBom
)
Copy-Item -LiteralPath (Join-Path $templateRoot ".env.example") `
    -Destination (Join-Path $resolvedOutputRoot "lumora.env.example") -Force

Write-Host "Release Bundle: $bundlePath"
Write-Host "SHA256: $bundleHash"
