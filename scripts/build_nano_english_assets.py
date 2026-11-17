"""Rebuild the bundled Nano English data from pinned, public local inputs.

Does not import the application, load environment files, download models, or run
inference. See packages/shared/src/speech/nano/assets/README.md for provenance.
"""

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path

INPUTS = {
    "golds": (
        "us_gold.json",
        "dc414872a49a28ae6c141463d502fd945f3b2fde040484fdc47d00cc4612686f",
    ),
    "silvers": (
        "us_silver.json",
        "de8f67be911bb6c659187b4a65fd966b6a30e56350e0f790d763210b053ac475",
    ),
    "tokenizer": (
        "spacy-en-tokenizer.json",
        "f641d28c5378c0cb5d708443bbba8191f6e5278a0a5a88006363d8d758077aac",
    ),
}
CMU_SHA256 = "ae564e1a76df3501058a5ec99d135d016759c9475042fb6c3811374daee1ef04"
ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "packages/shared/src/speech/nano/assets"


def read_verified(path: Path, digest: str) -> object:
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f"Unexpected public source data: {path.name}")
    return json.loads(raw)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--titan-data",
        type=Path,
        required=True,
        help="speech-g2p 0.2.0 package/data directory",
    )
    parser.add_argument(
        "--cmu", type=Path, required=True, help="Pinned Nano g2p/cmu_misaki_us.json"
    )
    parser.add_argument(
        "--output", type=Path, default=ASSETS / "english-frontend.json.gz"
    )
    args = parser.parse_args()
    data = {
        key: read_verified(args.titan_data / name, digest)
        for key, (name, digest) in INPUTS.items()
    }
    # Keep the COMPLETE dictionary, including words that lexicons mark nullable.
    data["cmu"] = read_verified(args.cmu, CMU_SHA256)
    # Notices travel with the actual asset on native, web, and desktop builds.
    data["notices"] = (ASSETS / "NOTICE.txt").read_text(encoding="utf-8")
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    buffer = io.BytesIO()
    with gzip.GzipFile(
        filename="", mode="wb", fileobj=buffer, mtime=0, compresslevel=9
    ) as output:
        output.write(raw)
    compressed = buffer.getvalue()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(compressed)
    print(
        json.dumps(
            {"bytes": len(compressed), "sha256": hashlib.sha256(compressed).hexdigest()}
        )
    )
    print("Update NANO_ENGLISH_FRONTEND in catalog.ts when these values change.")


if __name__ == "__main__":
    main()
