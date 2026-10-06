"""Export only the configured delivery verification key, without enabling edge.

Run with the backend's ordinary protected environment. Configure its intended
Cloudflare origin/deployment first; this command changes no setting or resource.
The output is a JSON array suitable for the operator's DELIVERY_PUBLIC_KEYS.
"""

import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def main() -> int:
    try:
        from app.config import settings
        from app.services.content.core.content_delivery_security import DeliverySecurity

        security = DeliverySecurity(
            settings.model_copy(update={"CONTENT_DELIVERY_BACKEND": "edge"})
        )
        print(json.dumps([security.signing_public_key], separators=(",", ":")))
        return 0
    except Exception:
        # Settings/crypto failures must not print raw environment values.
        print(
            "Delivery key export failed: check protected backend configuration.",
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
