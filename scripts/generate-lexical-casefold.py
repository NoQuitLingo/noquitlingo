"""Generate the Unicode casefold exceptions used by local lexical identity.

This is source generation only. Keep it aligned with the backend Python Unicode
version when upgrading Python; NFKC and whitespace rules remain in lexicalIdentity.ts.
"""

import json
import sys
import unicodedata
from pathlib import Path

root = Path(__file__).resolve().parents[1]
python_version = ".".join(str(part) for part in sys.version_info[:2])
if python_version != (root / ".python-version").read_text(encoding="utf-8").strip():
    raise SystemExit(
        "Generate lexical casefold data with the repository-pinned Python."
    )

exceptions = {
    chr(code): chr(code).casefold()
    for code in range(sys.maxunicode + 1)
    if chr(code).casefold() != chr(code).lower()
}
target = root / "packages/shared/src/utils/lexicalCasefold.json"
artifact = {
    "format": 1,
    "pythonVersion": python_version,
    "unicodeVersion": unicodedata.unidata_version,
    "mappings": exceptions,
}
target.write_text(
    json.dumps(artifact, ensure_ascii=True, indent=2) + "\n", encoding="utf-8"
)
print(
    f"Generated {len(exceptions)} casefold exceptions (Unicode {unicodedata.unidata_version})."
)
