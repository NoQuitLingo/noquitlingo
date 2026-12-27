"""Build exactly the requested Expo ABIs; never copy dictionary originals."""

from __future__ import annotations
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

MODULE = Path(__file__).resolve().parents[1]
CORE = MODULE.parents[3] / "packages/native/mdict-reader"
TARGETS = {
    "arm64-v8a": ("aarch64-linux-android", "aarch64-linux-android"),
    "armeabi-v7a": ("armv7-linux-androideabi", "armv7a-linux-androideabi"),
    "x86_64": ("x86_64-linux-android", "x86_64-linux-android"),
    "x86": ("i686-linux-android", "i686-linux-android"),
}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--abis", required=True)
    parser.add_argument("--ndk", required=True)
    args = parser.parse_args()
    host = (
        "windows-x86_64"
        if os.name == "nt"
        else "darwin-x86_64"
        if sys.platform == "darwin"
        else "linux-x86_64"
    )
    bin_dir = Path(args.ndk) / "toolchains/llvm/prebuilt" / host / "bin"
    for abi in args.abis.split(","):
        if abi not in TARGETS:
            raise SystemExit(f"Unsupported build ABI: {abi}")
        target, clang = TARGETS[abi]
        env = os.environ.copy()
        prefix = "CARGO_TARGET_" + target.upper().replace("-", "_")
        compiler = str(
            bin_dir / (clang + "26-clang" + (".cmd" if os.name == "nt" else ""))
        )
        env[prefix + "_LINKER"] = compiler
        env["CC_" + target.replace("-", "_")] = compiler
        env["AR_" + target.replace("-", "_")] = str(
            bin_dir / ("llvm-ar.exe" if os.name == "nt" else "llvm-ar")
        )
        env[prefix + "_RUSTFLAGS"] = "-C link-arg=-Wl,-z,max-page-size=16384"
        subprocess.run(
            [
                "cargo",
                "+1.98.1",
                "build",
                "--locked",
                "--release",
                "--lib",
                "--target",
                target,
                "--manifest-path",
                str(CORE / "Cargo.toml"),
            ],
            env=env,
            check=True,
        )
        destination = MODULE / "android/build/generated/mdictJniLibs" / abi
        destination.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(
            CORE / "target" / target / "release/libnoquitlingo_mdict_reader.so",
            destination / "libnoquitlingo_mdict_reader.so",
        )


if __name__ == "__main__":
    main()
