"""Build the ignored Apple ARM64 device/simulator XCFramework before pod install."""

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    if sys.platform != "darwin":
        raise SystemExit(
            "Apple dictionary builds require macOS with Xcode and Rust 1.98.1"
        )
    module = Path(__file__).resolve().parents[1]
    reader = module.parents[3] / "packages/native/mdict-reader"
    build = module / "build"
    framework = build / "MdictReader.xcframework"
    stamp = build / "ios-native.sha256"
    # CocoaPods globs only cover its module root. Copy the authoritative header
    # into the ignored build tree for the mixed C/Swift pod umbrella.
    (build / "include").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(reader / "include/MdictReader.h", build / "include/MdictReader.h")
    shutil.copyfile(reader / "THIRD_PARTY_NOTICES.md", build / "THIRD_PARTY_NOTICES.md")
    digest = hashlib.sha256()
    inputs = [
        reader / "Cargo.toml",
        reader / "Cargo.lock",
        reader / "build.rs",
        Path(__file__).resolve(),
    ]
    for name in ("src", "include", "vendor", "native"):
        inputs.extend(p for p in (reader / name).rglob("*") if p.is_file())
    for path in sorted(inputs):
        digest.update(
            str(
                path.relative_to(reader) if path.is_relative_to(reader) else path.name
            ).encode()
        )
        digest.update(path.read_bytes())
    digest.update(subprocess.check_output(["xcodebuild", "-version"]))
    expected = digest.hexdigest()
    if (
        not args.force
        and framework.is_dir()
        and stamp.exists()
        and stamp.read_text() == expected
    ):
        print("Apple dictionary XCFramework is current")
        return
    build.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    env["CARGO_TARGET_DIR"] = str(build / "cargo")
    # Xcode/CocoaPods may export an SDKROOT for the opposite slice.
    for key in ("SDKROOT", "IPHONEOS_DEPLOYMENT_TARGET", "MACOSX_DEPLOYMENT_TARGET"):
        env.pop(key, None)
    env["IPHONEOS_DEPLOYMENT_TARGET"] = "16.4"
    targets = ("aarch64-apple-ios", "aarch64-apple-ios-sim")
    for target in targets:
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
                str(reader / "Cargo.toml"),
            ],
            env=env,
            check=True,
        )
    temporary = build / "MdictReader.next.xcframework"
    if temporary.exists():
        shutil.rmtree(temporary)
    command = ["xcodebuild", "-create-xcframework"]
    for target in targets:
        command += [
            "-library",
            str(build / "cargo" / target / "release/liblumoralingo_mdict_reader.a"),
            "-headers",
            str(reader / "include"),
        ]
    subprocess.run(command + ["-output", str(temporary)], check=True)
    if framework.exists():
        shutil.rmtree(framework)
    temporary.rename(framework)
    shutil.copyfile(reader / "THIRD_PARTY_NOTICES.md", build / "THIRD_PARTY_NOTICES.md")
    stamp.write_text(expected)


if __name__ == "__main__":
    main()
