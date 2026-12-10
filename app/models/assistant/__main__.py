"""Export the v2 WebSocket contract independently of HTTP OpenAPI."""

import json

from . import MESSAGE

print(json.dumps(MESSAGE.json_schema(), ensure_ascii=True))
