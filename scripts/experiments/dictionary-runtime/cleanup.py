"""Remove only this round's hash-verified fresh Android probe and verify profiles."""

import hashlib
import json
import pathlib
import subprocess
from importlib.machinery import SourceFileLoader

root = pathlib.Path(__file__).resolve().parent
m = SourceFileLoader("owned_runner", str(root / "android-runner.py")).load_module()
receipt = json.loads((root / "android-ownership.json").read_text())
assert receipt["package"] == m.PACKAGE and receipt["existedBefore"] is False
installed = m.adb("shell", "pm", "path", m.PACKAGE, check=False).stdout.strip()
assert installed.startswith("package:"), (
    "Probe absent or unexpected; inspect before cleanup"
)
data = subprocess.check_output(
    [m.ADB, "-s", m.SERIAL, "exec-out", "cat", installed.splitlines()[0][8:]],
    timeout=40,
)
assert hashlib.sha256(data).hexdigest() == receipt["apkSha256"], (
    "Refuse removing changed package"
)
out = m.adb("uninstall", m.PACKAGE).stdout
assert (
    "Success" in out
    and not m.adb("shell", "pm", "path", m.PACKAGE, check=False).stdout.strip()
)
profiles = []
for p in sorted(root.glob("electron-*-ownership.json")):
    r = json.loads(p.read_text())
    profile = pathlib.Path(r["profile"])
    assert profile.name.startswith("dictionary-qualification-")
    assert r.get("profileRemoved") and not profile.exists(), str(profile)
    profiles.append(dict(run=r["run"], profileRemoved=True, exit=r.get("exit")))
# Receipt proves this was the previously foreground main app. No data is cleared.
assert any(
    "com.lumoralingo.practice/.MainActivity" in x for x in receipt["foregroundBefore"]
)
m.adb("shell", "am", "start", "-W", "-n", "com.lumoralingo.practice/.MainActivity")
activities = m.adb("shell", "dumpsys", "activity", "activities").stdout
foreground = [
    x.strip()
    for x in activities.splitlines()
    if "mResumedActivity" in x or "topResumedActivity" in x
]
result = dict(
    androidPackage=m.PACKAGE,
    verifiedApkSha256=receipt["apkSha256"],
    uninstalled=True,
    profiles=profiles,
    foreground=foreground,
    forwards=m.adb("forward", "--list").stdout.splitlines(),
    reverse=m.adb("reverse", "--list").stdout.splitlines(),
    note="No device network settings or main app data changed; no debugger forwards created this round. Downloaded engine and synthetic evidence retained locally.",
)
(root / "cleanup-receipt.json").write_text(
    json.dumps(result, indent=2), encoding="utf-8"
)
print(json.dumps(result, indent=2))
