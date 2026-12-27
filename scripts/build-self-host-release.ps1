[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [ValidateSet("linux/amd64", "linux/arm64")]
    [string]$Platform = "linux/amd64",

    [string]$OutputRoot = "dist/self-host",

    [string]$PreviousManifest,

    [switch]$InitialBaseline,

    # The production helper supplies this when running the builder from a Git export.
    [string]$SourceCommit,

    # Keep the exact previous Gateway/Web image for a backend-only Release.
    [switch]$ReuseGateway,

    [switch]$Force,

    # Observed schema when the selected App was rolled back after online expansion.
    [string]$FromRevision
)

$ErrorActionPreference = "Stop"

if ($Version -notmatch '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$') {
    throw "Version must be SemVer with a v prefix, for example v0.2.0 or v0.2.0-rc.1."
}
if ($InitialBaseline -and $PreviousManifest) {
    throw "Use either -InitialBaseline or -PreviousManifest, not both."
}
if (-not $InitialBaseline -and -not $PreviousManifest) {
    throw "A Release requires -PreviousManifest or -InitialBaseline."
}
if ($ReuseGateway -and -not $PreviousManifest) {
    throw "-ReuseGateway requires -PreviousManifest."
}
if ($FromRevision -and (-not $PreviousManifest -or $FromRevision -cnotmatch '^[0-9A-Za-z_]+$')) {
    throw "-FromRevision requires an exact revision and -PreviousManifest."
}

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$sourceDirty = $false
if ($SourceCommit) {
    if ($SourceCommit -cnotmatch '^[0-9a-f]{40}$') {
        throw "SourceCommit must be an exact Git commit."
    }
    if (Test-Path -LiteralPath (Join-Path $repoRoot ".git")) {
        throw "SourceCommit is only valid when running from a committed source export."
    }
    Set-Location -LiteralPath $repoRoot
} else {
    $SourceCommit = (git -C $repoRoot rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or $SourceCommit -notmatch '^[0-9a-f]{40}$') {
        throw "Unable to resolve an exact Git source commit."
    }
    $dirty = @(git -C $repoRoot status --porcelain --untracked-files=normal)
    if ($LASTEXITCODE -ne 0) { throw "Unable to inspect Git worktree." }
    $sourceDirty = $dirty.Count -gt 0
    if ($sourceDirty) {
        Write-Warning "Building from a dirty worktree; the manifest will record source_dirty=true."
    }
}
$resolvedOutputRoot = if ([IO.Path]::IsPathRooted($OutputRoot)) {
    [IO.Path]::GetFullPath($OutputRoot)
} else {
    [IO.Path]::GetFullPath((Join-Path $repoRoot $OutputRoot))
}
$runtimeVersionPath = Join-Path $repoRoot "deploy/self-host/runtime-version"
$minimumNoQuitLingoVersion = (Get-Content -LiteralPath $runtimeVersionPath -Raw).Trim()
$runtimeVersionPattern = '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z'
if ($minimumNoQuitLingoVersion -notmatch $runtimeVersionPattern) {
    throw "deploy/self-host/runtime-version is invalid."
}

$dockerReadiness = Join-Path $repoRoot "scripts/self_host_docker.py"
uv run --no-project python $dockerReadiness
if ($LASTEXITCODE -ne 0) { throw "Local Docker readiness check failed; no images were built." }

$postgresSourceImages = @{
    "linux/amd64" = "postgres:17-alpine@sha256:7456ef82e5f5bc43d997f4781bbd7c0d6389bff397564649a356e206ba473aee"
    "linux/arm64" = "postgres:17-alpine@sha256:dfc2780980fe6ca2d158bfe4342660db5e4c6431fb969088e543430d09f8d0f2"
}
$postgresRef = ""
$postgresImageId = ""
$postgresMajor = 17
$includePostgresImage = $false
$arch = if ($Platform -eq "linux/amd64") { "amd64" } else { "arm64" }

if ($PreviousManifest) {
    $resolvedPreviousManifest = (Resolve-Path -LiteralPath $PreviousManifest).Path
    $previous = Get-Content -LiteralPath $resolvedPreviousManifest -Raw | ConvertFrom-Json
    $previousMinimum = $previous.runtime.minimum_noquitlingo_version
    if ($previous.manifest_version -ne 2 -or $previous.runtime_contract -cne "single-host-v1" -or
        $previousMinimum -isnot [string] -or $previousMinimum -notmatch $runtimeVersionPattern) {
        throw "Previous manifest requires a NoQuitLingo Runtime minimum."
    }
    if ([string]$previous.release.platform -ne $Platform) {
        throw "Previous manifest platform does not match the target platform."
    }
    $previousPostgresMajor = [int]$previous.images.postgres.major
    if ($previousPostgresMajor -ne 17) {
        throw "Normal Releases require a PostgreSQL 17 previous manifest; PostgreSQL major upgrades are not supported."
    }
    $previousRevision = if ($FromRevision) { $FromRevision } else { [string]$previous.database.alembic_revision }
    $postgresRef = [string]$previous.images.postgres.ref
    $postgresImageId = [string]$previous.images.postgres.image_id
    $postgresMajor = $previousPostgresMajor
} else {
    $postgresSourceRef = $postgresSourceImages[$Platform]
    Write-Host "Loading the initial PostgreSQL runtime for $Platform..."
    docker pull --platform $Platform $postgresSourceRef
    if ($LASTEXITCODE -ne 0) { throw "PostgreSQL image pull failed." }
    $postgresImageId = (docker image inspect --format '{{.Id}}' $postgresSourceRef).Trim()
    if ($LASTEXITCODE -ne 0) { throw "Unable to inspect PostgreSQL image identity." }
    if ($postgresSourceRef -notmatch '@sha256:([0-9a-f]{64})$') {
        throw "Initial PostgreSQL source is not digest-pinned."
    }
    $postgresRef = "noquitlingo/postgres:17-alpine-sha256-$($Matches[1].Substring(0, 16))-$arch"
    docker tag $postgresSourceRef $postgresRef
    if ($LASTEXITCODE -ne 0) { throw "Unable to tag the packaged PostgreSQL image." }
    $includePostgresImage = $true
}
if ($postgresRef -notmatch '^[A-Za-z0-9][A-Za-z0-9._/:@-]*$' -or $postgresImageId -notmatch '^sha256:[0-9a-f]{64}$') {
    throw "Previous PostgreSQL image metadata is invalid."
}

$platformName = $Platform.Replace("/", "-")
$releaseName = "noquitlingo-self-host-$Version-$platformName"
$releaseRoot = Join-Path $resolvedOutputRoot $releaseName
$imagesRoot = Join-Path $releaseRoot "images"
$imageTar = Join-Path $imagesRoot "noquitlingo-images-$Version-$platformName.tar"
$imageArchive = "$imageTar.gz"
$appTag = "noquitlingo/app:$Version-$arch"
$gatewayTag = "noquitlingo/gateway:$Version-$arch"

$proxyBuildArgs = @()
foreach ($proxyName in @("HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY")) {
    $proxyValue = [Environment]::GetEnvironmentVariable($proxyName)
    if (-not [string]::IsNullOrWhiteSpace($proxyValue)) {
        $proxyBuildArgs += @("--build-arg", "${proxyName}=${proxyValue}")
    }
}

if (Test-Path -LiteralPath $releaseRoot) {
    $existing = Get-Item -LiteralPath $releaseRoot -Force
    if (-not $Force -or -not $existing.PSIsContainer -or
        ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Release output already exists: $releaseRoot"
    }
    # Retry an empty build skeleton without recursively deleting a pre-existing tree.
    foreach ($entry in (Get-ChildItem -LiteralPath $releaseRoot -Force)) {
        if ($entry.Name -cne "images" -or -not $entry.PSIsContainer -or
            ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (Get-ChildItem -LiteralPath $entry.FullName -Force)) {
            throw "Refusing to replace existing Release output: $releaseRoot"
        }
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
    --label "org.opencontainers.image.revision=$SourceCommit" `
    --build-arg "INSTALL_CONTENT_OCR_LOCAL_CPU=false" `
    @proxyBuildArgs `
    --load `
    $repoRoot
if ($LASTEXITCODE -ne 0) { throw "App image build failed." }

$appImageId = (docker image inspect --format '{{.Id}}' $appTag).Trim()
if ($LASTEXITCODE -ne 0) { throw "Unable to inspect App image identity." }
$headOutput = @(docker run --rm --pull=never --network none --entrypoint alembic $appImageId heads)
if ($LASTEXITCODE -ne 0) { throw "Unable to resolve Alembic head in the App image." }
$headMatches = @($headOutput | ForEach-Object {
    if ($_ -match '^([0-9A-Za-z_]+)\s+\(head\)') { $Matches[1] }
})
if ($headMatches.Count -ne 1) {
    throw "Single-host Releases require exactly one Alembic head."
}
$alembicRevision = $headMatches[0]
if ($PreviousManifest -and $previousRevision -ne $alembicRevision) {
    $gate = Join-Path $repoRoot "scripts/self_host_migration_gate.py"
    uv run --no-project python $gate --app-image $appImageId --from-revision $previousRevision --to-revision $alembicRevision
    if ($LASTEXITCODE -ne 0) { throw "Single-host migration round-trip gate failed." }
}

if ($ReuseGateway) {
    # The exact image already lives on the selected host. Preserve its reference
    # and identity; backend-only archives contain only the new App image.
    $gatewayTag = [string]$previous.images.gateway.ref
    $gatewayImageId = [string]$previous.images.gateway.image_id
    if ([string]::IsNullOrWhiteSpace($gatewayTag) -or $gatewayImageId -notmatch '^sha256:[0-9a-f]{64}$') {
        throw "Previous manifest has no valid Gateway image identity."
    }
    Write-Host "Reusing exact Gateway/Web image $gatewayImageId from the selected host."
} else {
    Write-Host "Building $gatewayTag for $Platform..."
    docker buildx build `
        --platform $Platform `
        --file (Join-Path $repoRoot "Dockerfile") `
        --target gateway `
        --tag $gatewayTag `
        --label "org.opencontainers.image.version=$Version" `
        --label "org.opencontainers.image.revision=$SourceCommit" `
        @proxyBuildArgs `
        --load `
        $repoRoot
    if ($LASTEXITCODE -ne 0) { throw "Gateway image build failed." }
}

if (-not $ReuseGateway) {
    $gatewayImageId = (docker image inspect --format '{{.Id}}' $gatewayTag).Trim()
    if ($LASTEXITCODE -ne 0) { throw "Unable to inspect Gateway image identity." }
}

$imagesToSave = @($appTag)
if (-not $ReuseGateway) { $imagesToSave += $gatewayTag }
if ($includePostgresImage) {
    $imagesToSave += $postgresRef
}
Write-Host "Writing the Release image archive..."
docker save --output $imageTar @imagesToSave
if ($LASTEXITCODE -ne 0) { throw "Image archive creation failed." }
$sourceStream = [IO.File]::OpenRead($imageTar)
$destinationStream = [IO.File]::Create($imageArchive)
$gzipStream = [IO.Compression.GZipStream]::new(
    $destinationStream,
    [IO.Compression.CompressionLevel]::SmallestSize
)
try {
    $sourceStream.CopyTo($gzipStream)
} finally {
    $gzipStream.Dispose()
    $destinationStream.Dispose()
    $sourceStream.Dispose()
}
Remove-Item -LiteralPath $imageTar

$utf8NoBom = [Text.UTF8Encoding]::new($false)
$createdAt = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")
$manifest = [ordered]@{
    manifest_version = 2
    runtime_contract = "single-host-v1"
    release = [ordered]@{
        version = $Version
        source_commit = $SourceCommit
        source_dirty = $sourceDirty
        created_at = $createdAt
        platform = $Platform
    }
    runtime = [ordered]@{
        minimum_noquitlingo_version = $minimumNoQuitLingoVersion
    }
    images = [ordered]@{
        app = [ordered]@{ ref = $appTag; image_id = $appImageId }
        gateway = [ordered]@{ ref = $gatewayTag; image_id = $gatewayImageId }
        postgres = [ordered]@{
            ref = $postgresRef
            image_id = $postgresImageId
            major = $postgresMajor
        }
    }
    database = [ordered]@{ alembic_revision = $alembicRevision }
}
[IO.File]::WriteAllText(
    (Join-Path $releaseRoot "release-manifest.json"),
    (($manifest | ConvertTo-Json -Depth 8) + "`n"),
    $utf8NoBom
)

$bootstrap = @(
    "RUNTIME_CONTRACT=single-host-v1"
    "MINIMUM_NOQUITLINGO_VERSION=$minimumNoQuitLingoVersion"
    "RELEASE_VERSION=$Version"
    "RELEASE_PLATFORM=$Platform"
    "APP_IMAGE_REF=$appTag"
    "APP_IMAGE_ID=$appImageId"
    "GATEWAY_IMAGE_REF=$gatewayTag"
    "GATEWAY_IMAGE_ID=$gatewayImageId"
    "DEFAULT_POSTGRES_IMAGE=$postgresRef"
    "DEFAULT_POSTGRES_IMAGE_ID=$postgresImageId"
    "POSTGRES_MAJOR=$postgresMajor"
    "ALEMBIC_REVISION=$alembicRevision"
) -join "`n"
[IO.File]::WriteAllText(
    (Join-Path $releaseRoot "release-bootstrap.env"),
    "$bootstrap`n",
    $utf8NoBom
)

Write-Host "Release Descriptor: $releaseRoot"
Write-Host "Image Archive: $imageArchive"
