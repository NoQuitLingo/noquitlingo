"""Build the arm64 P0 JNI library and isolated Android test APK (no Expo rebuild)."""

from __future__ import annotations
import argparse
import os
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install", action="store_true")
    args = parser.parse_args()
    subprocess.run(
        [__import__("sys").executable, str(ROOT / "scripts/generate_notices.py")],
        check=True,
    )
    sdk = Path(
        os.environ.get("ANDROID_HOME", str(Path.home() / "AppData/Local/Android/Sdk"))
    )
    ndks = sorted(
        (sdk / "ndk").glob("*"), key=lambda p: tuple(int(n) for n in p.name.split("."))
    )
    if not ndks:
        raise SystemExit("Install an Android NDK first")
    host = (
        "windows-x86_64"
        if os.name == "nt"
        else (
            "darwin-x86_64"
            if __import__("sys").platform == "darwin"
            else "linux-x86_64"
        )
    )
    toolchain = ndks[-1] / "toolchains/llvm/prebuilt" / host
    env = os.environ.copy()
    linker = (
        toolchain
        / "bin"
        / (
            "aarch64-linux-android26-clang.cmd"
            if os.name == "nt"
            else "aarch64-linux-android26-clang"
        )
    )
    env["CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER"] = str(linker)
    env["CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS"] = (
        "-C link-arg=-Wl,-z,max-page-size=16384"
    )
    subprocess.run(
        [
            "cargo",
            "build",
            "--locked",
            "--release",
            "--lib",
            "--target",
            "aarch64-linux-android",
            "--manifest-path",
            str(ROOT / "Cargo.toml"),
        ],
        env=env,
        check=True,
    )
    output = ROOT / "android-p0/app/build/generated/mdictJniLibs/arm64-v8a"
    output.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(
        ROOT / "target/aarch64-linux-android/release/libnoquitlingo_mdict_reader.so",
        output / "libnoquitlingo_mdict_reader.so",
    )
    wrapper = ROOT / (
        "android-p0/gradlew.bat" if os.name == "nt" else "android-p0/gradlew"
    )
    subprocess.run(
        [
            str(wrapper),
            "-p",
            str(ROOT / "android-p0"),
            ":app:assembleDebug",
            "--console=plain",
        ],
        env=env,
        check=True,
    )
    apk = ROOT / "android-p0/app/build/outputs/apk/debug/app-debug.apk"
    print(f"P0 APK: {apk}")
    if args.install:
        subprocess.run(["adb", "install", "-r", str(apk)], check=True)


if __name__ == "__main__":
    main()
