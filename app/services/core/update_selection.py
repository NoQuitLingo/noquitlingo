"""Read-only release policy. A server version is compatibility data, never a URL."""

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from app.models.core.update_schemas import (
    Channel,
    UpdateArtifact,
    UpdateCheckRequest,
    UpdateCheckResponse,
    UpdateFile,
    UpdateManifest,
    UpdateNotes,
    UpdateOffer,
)


@dataclass(frozen=True)
class PublishedRelease:
    manifest: UpdateManifest
    mirror: str

    def offer(self) -> UpdateOffer:
        release = self.manifest
        folder = (
            f"{release.platform}/{release.arch}/{release.channel}/{release.version}"
        )

        def artifact(file: UpdateFile) -> UpdateArtifact:
            return UpdateArtifact(
                **file.model_dump(),
                url=f"https://downloads.lumoralingo.com/{folder}/{file.name}",
                fallback_url=f"https://github.com/{self.mirror}/releases/download/{release.tag}/{file.name}",
            )

        return UpdateOffer(
            version=release.version,
            build=release.build,
            channel=release.channel,
            minimum_server_version=release.minimum_server_version,
            installer=artifact(release.installer),
            assets=[artifact(file) for file in release.assets],
        )


# Release tags have two allowed forms. Server builds can also have a leading v,
# other SemVer prerelease identifiers, or build metadata (ignored for ordering).
_SEMVER = re.compile(
    r"v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"
    r"(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
    r"(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
)


def version_key(version: str) -> tuple:
    match = _SEMVER.fullmatch(version)
    if not match:
        raise ValueError("Invalid semantic version")
    major, minor, patch, prerelease = match.groups()
    parts = prerelease.split(".") if prerelease else []
    if any(part.isdigit() and len(part) > 1 and part.startswith("0") for part in parts):
        raise ValueError("Invalid numeric prerelease")
    identifiers = tuple(
        (0, int(part)) if part.isdigit() else (1, part) for part in parts
    )
    return int(major), int(minor), int(patch), not prerelease, identifiers


def visible_channels(channel: Channel, enabled: Sequence[Channel]) -> list[Channel]:
    if channel not in enabled:
        raise ValueError("Update channel is disabled")
    return list(enabled) if channel == "preview" else ["stable"]


def select_update(
    request: UpdateCheckRequest,
    releases: Iterable[PublishedRelease],
    *,
    default: Channel,
    enabled: Sequence[Channel],
) -> UpdateCheckResponse:
    channel = request.channel or default
    visible = visible_channels(channel, enabled)
    candidates = sorted(
        (
            release
            for release in releases
            if release.manifest.platform == request.platform
            and release.manifest.arch == request.arch
            and release.manifest.distribution == request.distribution
            and release.manifest.channel in visible
        ),
        key=lambda release: version_key(release.manifest.version),
        reverse=True,
    )
    installed = version_key(request.installed_version)
    # A local update replaces the embedded server together with the desktop app.
    local = request.deployment == "local"
    try:
        server = version_key(request.backend_version or "")
    except ValueError:
        server = None
    floor = (
        version_key(request.minimum_client_version)
        if request.minimum_client_version and not local
        else None
    )
    unknown = not local and server is None
    client_old = floor is not None and installed < floor
    latest = candidates[0].manifest if candidates else None
    newer = [
        release
        for release in candidates
        if version_key(release.manifest.version) > installed
        and (
            request.installed_build is None
            or (release.manifest.build or 0) > request.installed_build
        )
    ]

    def supports_server(minimum: str | None) -> bool:
        return (
            local
            or minimum is None
            or (server is not None and server >= version_key(minimum))
        )

    recommended = next(
        (
            release
            for release in newer
            if supports_server(release.manifest.minimum_server_version)
            and (floor is None or version_key(release.manifest.version) >= floor)
        ),
        None,
    )
    if recommended:
        status = "available"
    elif unknown:
        status = "unknown"
    elif client_old:
        status = "client_too_old"
    elif not supports_server(request.minimum_server_version) or newer:
        status = "server_too_old"
    else:
        status = "up_to_date"

    # A higher client floor must never turn an unknown server or a dead end
    # into a blocking prompt. Notes cover the upgrade, not incompatible future builds.
    notes = []
    if recommended:
        through = version_key(recommended.manifest.version)
        notes = [
            UpdateNotes(
                version=release.manifest.version, highlights=release.manifest.highlights
            )
            for release in newer
            if version_key(release.manifest.version) <= through
            and release.manifest.highlights
        ]
    return UpdateCheckResponse(
        channel=channel,
        enabled_channels=list(enabled),
        status=status,
        mandatory=bool(recommended and client_old and not unknown),
        latest_version=latest.version if latest else None,
        latest_minimum_server_version=latest.minimum_server_version if latest else None,
        recommended=recommended.offer() if recommended else None,
        notes=notes,
    )
