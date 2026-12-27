"""Update Center wire contracts. Only official publishers provide artifact metadata."""

from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

Channel = Literal["stable", "preview"]
Platform = Literal["windows", "android"]
Version = Annotated[
    str,
    Field(
        max_length=80,
        pattern=r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-beta\.[1-9][0-9]*)?$",
    ),
]
Build = Annotated[int, Field(strict=True, ge=1, le=2100000000)]
Highlights = dict[
    Annotated[str, Field(pattern=r"^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$", max_length=24)],
    Annotated[
        list[Annotated[str, Field(min_length=1, max_length=1000)]], Field(max_length=20)
    ],
]


class UpdateTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")

    platform: Platform
    arch: Literal["x64", "universal"]
    distribution: Literal["nsis", "apk"]

    @model_validator(mode="after")
    def supported_target(self) -> Self:
        expected = (
            ("x64", "nsis") if self.platform == "windows" else ("universal", "apk")
        )
        if (self.arch, self.distribution) != expected:
            raise ValueError("Unsupported update target")
        return self


class UpdateCheckRequest(UpdateTarget):
    channel: Channel | None = None
    installed_version: Version
    installed_build: Build | None = None
    deployment: Literal["hosted", "self_hosted", "local"]
    backend_version: str | None = Field(default=None, max_length=96)
    minimum_client_version: Version | None = None
    minimum_server_version: Version | None = None

    @model_validator(mode="after")
    def validate_installation(self) -> Self:
        if (self.platform == "android") != (self.installed_build is not None):
            raise ValueError("Only Android requires an installed build number")
        if self.deployment == "local" and self.platform != "windows":
            raise ValueError("Only Windows bundles a local server")
        return self


class UpdateFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")
    size: int = Field(strict=True, gt=0, le=2147483647)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    sha512: str = Field(pattern=r"^[A-Za-z0-9+/]{86}==$", description="Base64 SHA-512")


def release_tag(platform: Platform, version: str) -> str:
    family = "desktop" if platform == "windows" else "mobile"
    return f"{family}-v{version}"


class UpdateManifest(UpdateTarget):
    version: Version
    build: Build | None = None
    channel: Channel
    minimum_server_version: Version | None = None
    commit: str = Field(pattern=r"^[0-9a-f]{40}$")
    highlights: Highlights = Field(max_length=32)
    installer: UpdateFile
    assets: list[UpdateFile] = Field(max_length=4)

    @property
    def tag(self) -> str:
        return release_tag(self.platform, self.version)

    @model_validator(mode="after")
    def verify_assets(self) -> Self:
        if (self.channel == "preview") != ("-beta." in self.version):
            raise ValueError("Version and release channel disagree")
        if (self.platform == "android") != (self.build is not None):
            raise ValueError("Only Android requires a build number")
        names = {f.name for f in self.assets}
        if len(names) != len(self.assets) or self.installer.name in names:
            raise ValueError("Duplicate release files")
        if self.platform == "windows":
            installer = f"noquitlingo-desktop-{self.version}-win-x64.exe"
            required = {installer + ".blockmap", "latest.yml"}
        else:
            installer = f"noquitlingo-android-v{self.version}-{self.build}.apk"
            required = {installer + ".sha256"}
        if self.installer.name != installer or names != required:
            raise ValueError("Unexpected release files")
        return self


class UpdateWithdrawal(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tag: str = Field(
        pattern=r"^(desktop|mobile)-v[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$",
        max_length=96,
    )


class UpdateArtifact(UpdateFile):
    url: str
    fallback_url: str


class UpdateOffer(BaseModel):
    version: Version
    build: Build | None
    channel: Channel
    minimum_server_version: Version | None
    installer: UpdateArtifact
    assets: list[UpdateArtifact]


class UpdateNotes(BaseModel):
    version: Version
    highlights: Highlights


class UpdateCheckResponse(BaseModel):
    channel: Channel
    enabled_channels: list[Channel]
    status: Literal[
        "available", "up_to_date", "server_too_old", "client_too_old", "unknown"
    ]
    mandatory: bool
    latest_version: Version | None
    latest_minimum_server_version: Version | None
    recommended: UpdateOffer | None
    notes: list[UpdateNotes]
