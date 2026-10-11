"""Owned standalone Android experiments. No main app or corpus mutations."""

import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parent
PACKAGE = "com.lumoralingo.dictionaryqualificationprobe"
ADB = shutil.which("adb")
SERIAL = os.environ["ANDROID_SERIAL"]


def adb(*args, check=True):
    p = subprocess.run(
        [ADB, "-s", SERIAL, *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=40,
    )
    if check and p.returncode:
        raise RuntimeError(p.stderr or p.stdout)
    return p


def install(update=False):
    installed = adb("shell", "pm", "path", PACKAGE, check=False).stdout.strip()
    if update:
        previous = json.loads((ROOT / "android-ownership.json").read_text())
        assert (
            previous["existedBefore"] is False
            and previous["package"] == PACKAGE
            and installed.startswith("package:")
        )
        data = subprocess.check_output(
            [ADB, "-s", SERIAL, "exec-out", "cat", installed.splitlines()[0][8:]],
            timeout=40,
        )
        assert hashlib.sha256(data).hexdigest() == previous["apkSha256"], (
            "Installed probe has changed; refuse update"
        )
        (
            ROOT / ("android-ownership-" + previous["apkSha256"][:12] + ".json")
        ).write_text(json.dumps(previous, indent=2))
    else:
        assert not installed, "Refuse replacing an existing package"
    apk = ROOT / "android/app/build/outputs/apk/debug/app-debug.apk"
    bt = pathlib.Path(os.environ["ANDROID_HOME"]) / "build-tools/36.1.0"
    badging = subprocess.check_output(
        [str(bt / "aapt.exe"), "dump", "badging", str(apk)], text=True, encoding="utf-8"
    )
    assert "name='" + PACKAGE + "'" in badging
    signing = subprocess.check_output(
        [str(bt / "apksigner.bat"), "verify", "--verbose", "--print-certs", str(apk)],
        text=True,
    )
    before = adb("shell", "dumpsys", "activity", "activities").stdout
    receipt = dict(
        package=PACKAGE,
        existedBefore=False,
        serial=SERIAL,
        apkSha256=hashlib.sha256(apk.read_bytes()).hexdigest(),
        certificateSha256=re.search(
            r"certificate SHA-256 digest: ([a-f0-9]+)", signing
        ).group(1),
        foregroundBefore=[
            x.strip()
            for x in before.splitlines()
            if "mResumedActivity" in x or "topResumedActivity" in x
        ],
    )
    (ROOT / "android-ownership.json").write_text(
        json.dumps(receipt, indent=2), encoding="utf-8"
    )
    if update:
        assert previous["certificateSha256"] == receipt["certificateSha256"]
        receipt["foregroundBefore"] = previous["foregroundBefore"]
        (ROOT / "android-ownership.json").write_text(
            json.dumps(receipt, indent=2), encoding="utf-8"
        )
    print(adb("install", *(["-r"] if update else []), str(apk)).stdout)
    print(json.dumps(receipt, indent=2))


def run(mode, header=True, block=True, empty=False):
    label = (
        f"{mode}-header{int(header)}-block{int(block)}"
        + ("-empty" if empty else "")
        + next(
            (
                "-" + x.removeprefix("--tag=")
                for x in sys.argv
                if x.startswith("--tag=")
            ),
            "",
        )
    )
    assert not (ROOT / f"android-{label}.json").exists(), (
        "Preserve previous receipt; choose a new label"
    )
    ownership = json.loads((ROOT / "android-ownership.json").read_text())
    assert ownership["package"] == PACKAGE and ownership["existedBefore"] is False
    adb("shell", "am", "force-stop", PACKAGE)
    run_id = label + "-" + str(time.time_ns())
    adb(
        "shell",
        "am",
        "start",
        "-W",
        "-n",
        PACKAGE + "/.MainActivity",
        "--es",
        "run",
        run_id,
        "--es",
        "mode",
        mode,
        "--ez",
        "header",
        str(header).lower(),
        "--ez",
        "networkBlock",
        str(block).lower(),
        "--ez",
        "emptyPolicy",
        str(empty).lower(),
    )
    deadline = time.monotonic() + 28
    events = []
    while time.monotonic() < deadline:
        p = adb("shell", "run-as", PACKAGE, "cat", "files/current.jsonl", check=False)
        events = []
        for line in p.stdout.splitlines():
            try:
                j = json.loads(line)
                if j.get("run") == run_id:
                    events.append(j)
            except json.JSONDecodeError:
                pass
        if any(x["kind"] in ["summary", "fatal"] for x in events):
            break
        time.sleep(0.6)
    result = dict(
        label=label,
        events=events,
        summary=next((x["value"] for x in events if x["kind"] == "summary"), None),
    )
    (ROOT / f"android-{label}.json").write_text(
        json.dumps(result, indent=2), encoding="utf-8"
    )
    print(json.dumps(result, indent=2))
    adb("shell", "am", "force-stop", PACKAGE)
    assert result["summary"] is not None, (
        "No complete summary; inspect owned app diagnostics"
    )


if __name__ == "__main__":
    if sys.argv[1] == "install":
        install("--update-owned" in sys.argv)
    else:
        run(sys.argv[1], sys.argv[2] != "0", sys.argv[3] != "0", "--empty" in sys.argv)
