"""Export the v2 WebSocket contract independently of HTTP OpenAPI."""

import json

from app.assistant_config import MODEL_PROFILES

from . import MESSAGE

schema = MESSAGE.json_schema()
# Validate the recipient on clients without copying the deployment allowlist.
schema["x-model-providers"] = {
    model_id: profile.provider for model_id, profile in MODEL_PROFILES.items()
}
print(json.dumps(schema, ensure_ascii=True))
