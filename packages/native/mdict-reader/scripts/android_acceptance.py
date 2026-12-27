"""Focused P0 acceptance against a grant linked through the real system picker.

No shell-injected grants. --reboot-offline explicitly opts into reboot and radio
changes, restored in finally. Private reports stay in the selected output dir.
"""

from __future__ import annotations
import argparse
import io
import json
from pathlib import Path
import re
import subprocess
import tarfile
import time
import xml.etree.ElementTree as ET

PACKAGE = "com.noquitlingo.mdictp0"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--word", default="banana")
    parser.add_argument("--image", default="img/bananas.jpg")
    parser.add_argument("--audio", default="hwd/bre/7/brelasdebanana.mp3")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--reboot-offline", action="store_true")
    mode.add_argument(
        "--after-reboot-offline",
        action="store_true",
        help="Resume offline verification after an already recorded reboot/USB reconnection; do not reboot again.",
    )
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)

    def adb(*command: str, binary: bool = False, timeout: int = 60):
        result = subprocess.run(
            ["adb", "-s", args.serial, *command],
            capture_output=True,
            check=True,
            timeout=timeout,
        )
        return (
            result.stdout
            if binary
            else result.stdout.decode("utf-8", errors="replace").strip()
        )

    def app_file(name: str) -> bytes:
        archive = adb(
            "exec-out", "run-as", PACKAGE, "tar", "cf", "-", name, binary=True
        )
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            return tar.extractfile(name).read()

    def dump():
        adb("shell", "uiautomator", "dump", "/sdcard/NoQuitLingoMdictP0-ui.xml")
        archive = adb(
            "exec-out",
            "tar",
            "cf",
            "-",
            "-C",
            "/sdcard",
            "NoQuitLingoMdictP0-ui.xml",
            binary=True,
        )
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            raw = tar.extractfile("NoQuitLingoMdictP0-ui.xml").read()
        (args.output / "current-ui.xml").write_bytes(raw)
        return ET.fromstring(raw)

    def center(node) -> tuple[str, str]:
        x1, y1, x2, y2 = map(int, re.findall(r"\d+", node.attrib["bounds"]))
        return str((x1 + x2) // 2), str((y1 + y2) // 2)

    def tap(label: str):
        node = next(
            n
            for n in dump().iter("node")
            if n.attrib.get("text", "").casefold() == label.casefold()
        )
        adb("shell", "input", "tap", *center(node))

    def field(hint: str, value: str):
        node = next(n for n in dump().iter("node") if n.attrib.get("hint") == hint)
        adb("shell", "input", "tap", *center(node))
        old = node.attrib.get("text", "")
        adb("shell", "input", "keyevent", "KEYCODE_MOVE_END")
        if old:
            adb("shell", "input", "keyevent", *(["KEYCODE_DEL"] * len(old)))
        if value:
            adb("shell", "input", "text", value.replace(" ", "%s"))
        adb("shell", "input", "keyevent", "KEYCODE_BACK")

    def previous_report() -> bytes:
        try:
            return app_file("files/last-report.json")
        except subprocess.CalledProcessError:
            return b""

    def wait_report(previous: bytes, timeout: int = 30) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                raw = app_file("files/last-report.json")
                if raw != previous:
                    return json.loads(raw)
            except subprocess.CalledProcessError:
                pass
            time.sleep(0.15)
        raise AssertionError("New native proof report never arrived")

    original_wifi = adb("shell", "settings", "get", "global", "wifi_on")
    original_data = adb("shell", "settings", "get", "global", "mobile_data")
    offline = args.reboot_offline or args.after_reboot_offline
    receipt = {
        "original_wifi": original_wifi,
        "original_data": original_data,
        "reboot_offline": args.reboot_offline,
        "resumed_after_recorded_reboot": args.after_reboot_offline,
    }
    # Persist recovery information BEFORE rebooting, even if USB never returns.
    (args.output / "receipt.json").write_text(
        json.dumps(receipt, indent=2), encoding="utf-8"
    )
    try:
        if offline:
            adb("shell", "svc", "wifi", "disable")
            adb("shell", "svc", "data", "disable")
        if args.reboot_offline:
            adb("reboot")
            adb("wait-for-device", timeout=120)
            deadline = time.monotonic() + 120
            while adb("shell", "getprop", "sys.boot_completed") != "1":
                if time.monotonic() > deadline:
                    raise AssertionError("Android reboot did not finish")
                time.sleep(0.5)
            adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
            adb("shell", "wm", "dismiss-keyguard")
            # Reassert and record radio state after boot; no Internet permission
            # exists in this APK even if an OS radio state cannot be inferred.
            adb("shell", "svc", "wifi", "disable")
            adb("shell", "svc", "data", "disable")
        if args.after_reboot_offline:
            assert adb("shell", "getprop", "sys.boot_completed") == "1"
            receipt["uptime_after_reconnection"] = adb("shell", "uptime")
        adb("shell", "am", "force-stop", PACKAGE)
        # sys.boot_completed can precede ActivityManager/package readiness.
        # Preserve transient launch failures and wait for this actual Activity.
        launch_deadline = time.monotonic() + 30
        receipt["launch_attempts"] = []
        while True:
            try:
                launched = adb(
                    "shell", "am", "start", "-W", "-n", PACKAGE + "/.MainActivity"
                )
                receipt["launch_attempts"].append({"success": True, "output": launched})
                break
            except subprocess.CalledProcessError as exc:
                receipt["launch_attempts"].append(
                    {
                        "success": False,
                        "output": exc.stdout.decode("utf-8", errors="replace"),
                        "error": exc.stderr.decode("utf-8", errors="replace"),
                    }
                )
                if time.monotonic() > launch_deadline:
                    raise
                time.sleep(0.25)
        ui = dump()
        assert any(
            "RESTORED persisted read-only grant" in n.attrib.get("text", "")
            for n in ui.iter("node")
        ), "Persisted tree grant did not restore"
        receipt["wifi_during_proof"] = adb(
            "shell", "settings", "get", "global", "wifi_on"
        )
        receipt["mobile_data_during_proof"] = adb(
            "shell", "settings", "get", "global", "mobile_data"
        )
        receipt["permissions"] = adb("shell", "dumpsys", "activity", "permissions")
        if offline:
            assert (
                receipt["wifi_during_proof"] == "0"
                and receipt["mobile_data_during_proof"] == "0"
            ), "Radios were not disabled"
        assert re.search(
            r"targetPkg="
            + re.escape(PACKAGE)
            + r"\s+mode=0x1\b[^\n]*\bpersisted=0x1\b",
            receipt["permissions"],
        ), "Grant was not persisted READ-only"
        field("Original-case query", args.word)
        field("MDD image key (optional)", args.image)
        field("MDD audio key (optional)", args.audio)
        previous = previous_report()
        tap("Read originals (cold + repeat)")
        report = wait_report(previous)
        assert "code" not in report, report
        assert report["queries"][0]["query"] == args.word
        assert report["queries"][0]["page"]["status"] == "found"
        assert report["mdx"]["io"]["record_reads"] == 0
        assert report["mdd"]["io"]["record_reads"] == 0
        assert report["descriptor_checks"]["mdx_offset"] == "7"
        assert report["descriptor_checks"]["mdd_offset"] == "7"
        assert report["descriptor_checks"]["originals_still_open"]
        assert (
            report["queries"][0]["io_after_cold"]
            == report["queries"][0]["io_after_warm"]
        )
        (args.output / "offline-report.json").write_text(
            json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        (args.output / "offline-image.png").write_bytes(
            adb("exec-out", "screencap", "-p", binary=True)
        )
        tap("Play local audio")
        receipt["audio_playback"] = json.loads(app_file("files/audio-report.json"))
        assert receipt["audio_playback"]["is_playing"], receipt["audio_playback"]
        receipt["audio_dump"] = adb("shell", "dumpsys", "media.player")
        receipt["meminfo"] = adb("shell", "dumpsys", "meminfo", PACKAGE)
        receipt["app_storage"] = adb(
            "shell", "run-as", PACKAGE, "du", "-ak", "files", "cache", "shared_prefs"
        )
        tap("Test non-seekable pipe")
        receipt["pipe"] = app_file("files/pipe-report.txt").decode("utf-8")
        assert "PIPE REJECTED: unsupported" in receipt["pipe"], receipt["pipe"]

        # Same worker/token path: cancellation fences publication even when native
        # work completes just before the gesture. Core mid-read cancellation is
        # separately covered by authored Rust tests.
        ui = dump()
        read = next(
            n
            for n in ui.iter("node")
            if n.attrib.get("text", "").casefold() == "read originals (cold + repeat)"
        )
        cancel = next(
            n
            for n in ui.iter("node")
            if n.attrib.get("text", "").casefold() == "cancel"
        )
        previous = previous_report()
        adb(
            "shell", "input", "tap", *center(read), ";", "input", "tap", *center(cancel)
        )
        cancelled = wait_report(previous)
        assert cancelled.get("code") == "cancelled", cancelled
        receipt["cancelled"] = cancelled
        receipt["result"] = "pass"
    except BaseException as exc:
        receipt["result"] = "failed"
        receipt["failure"] = str(exc)
        raise
    finally:
        receipt["restoration_errors"] = []
        if offline:
            for radio, original in [("wifi", original_wifi), ("data", original_data)]:
                try:
                    adb(
                        "shell",
                        "svc",
                        radio,
                        "enable" if original == "1" else "disable",
                        timeout=10,
                    )
                except (subprocess.SubprocessError, OSError) as exc:
                    receipt["restoration_errors"].append(f"{radio}: {exc}")
        for key, setting in [
            ("restored_wifi", "wifi_on"),
            ("restored_data", "mobile_data"),
        ]:
            try:
                receipt[key] = adb(
                    "shell", "settings", "get", "global", setting, timeout=10
                )
            except (subprocess.SubprocessError, OSError):
                receipt[key] = "unverified: reconnect USB and restore manually"
        (args.output / "receipt.json").write_text(
            json.dumps(receipt, indent=2, ensure_ascii=False), encoding="utf-8"
        )
    if offline and (
        receipt["restoration_errors"]
        or receipt["restored_wifi"] != original_wifi
        or receipt["restored_data"] != original_data
    ):
        receipt["result"] = "radio-restoration-failed"
        (args.output / "receipt.json").write_text(
            json.dumps(receipt, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        raise AssertionError(
            "Native proof passed, but radio restoration failed; reconnect and restore the recorded original settings"
        )
    print("P0 Android acceptance PASS:", args.output)


if __name__ == "__main__":
    main()
