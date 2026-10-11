"""Download an isolated official Electron binary; do not change repo dependencies."""

import hashlib
import json
import pathlib
import urllib.request
import zipfile

root = pathlib.Path(__file__).resolve().parent / "electron-44.7.0"
root.mkdir(exist_ok=True)
version = "44.7.0"
name = f"electron-v{version}-win32-x64.zip"
base = f"https://github.com/electron/electron/releases/download/v{version}/"
sumfile = root.parent / "electron-SHASUMS256.txt"
sums = (
    sumfile.read_text()
    if sumfile.exists()
    else urllib.request.urlopen(base + "SHASUMS256.txt", timeout=60)
    .read()
    .decode("utf-8")
)
expected = next(
    line.split()[0]
    for line in sums.splitlines()
    if line.split()[-1].lstrip("*") == name
)
archive = root / name
if not archive.exists():
    with urllib.request.urlopen(base + name, timeout=120) as r, archive.open("xb") as f:
        while data := r.read(1024 * 1024):
            f.write(data)
actual = hashlib.file_digest(archive.open("rb"), "sha256").hexdigest()
assert actual == expected, (actual, expected)
with zipfile.ZipFile(archive) as z:
    for entry in z.infolist():
        assert (root / entry.filename).resolve().is_relative_to(root.resolve())
    z.extractall(root)
receipt = dict(
    version=version,
    url=base + name,
    sha256=actual,
    checksumURL=base + "SHASUMS256.txt",
    executable=str(root / "electron.exe"),
)
(root / "download-receipt.json").write_text(json.dumps(receipt, indent=2))
print(json.dumps(receipt, indent=2))
