"""Export the v2 WebSocket contract independently of HTTP OpenAPI."""

import json

from . import MESSAGE, Providers

# Discovery is authenticated HTTP on the dev-only routers, not a socket message.
schema = MESSAGE.json_schema()
schema["$defs"]["Providers"] = Providers.model_json_schema()
print(json.dumps(schema, ensure_ascii=True))
