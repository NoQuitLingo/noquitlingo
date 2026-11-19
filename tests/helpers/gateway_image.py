"""Read the pinned base image for the self-host gateway tests."""

import re
from pathlib import Path


def read_gateway_image(dockerfile: Path) -> str:
    match = re.search(
        r"^FROM[ \t]+(?:--platform=\S+[ \t]+)?(\S+)[ \t]+AS[ \t]+gateway[ \t]*$",
        dockerfile.read_text(encoding="utf-8"),
        flags=re.IGNORECASE | re.MULTILINE,
    )
    if match is None:
        raise ValueError(f"Missing gateway stage in {dockerfile}")
    image = match[1]
    if not re.fullmatch(r"[^@]+@sha256:[0-9a-f]{64}", image):
        raise ValueError(f"Gateway base image must be pinned by SHA-256: {image}")
    return image
