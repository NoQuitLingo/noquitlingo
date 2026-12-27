"""Real Sentry SDK, synthetic configuration and an entirely in-memory transport."""

from pydantic import SecretStr
from sentry_sdk.transport import Transport

from app.config import Settings


class MemorySentryTransport(Transport):
    def __init__(self):
        super().__init__()
        self.envelopes = []
        self.wires = []
        self.closed = False

    def capture_envelope(self, envelope):
        self.envelopes.append(envelope)
        self.wires.append(envelope.serialize())

    def kill(self):
        self.closed = True

    @property
    def events(self):
        return [
            item.payload.json
            for envelope in self.envelopes
            for item in envelope.items
            if item.type == "event"
        ]


def sentry_settings(**overrides):
    values = {
        "SENTRY_ENABLED": True,
        "SENTRY_DSN": SecretStr("https://public@sentry.example.invalid/1"),
        "SENTRY_ENVIRONMENT": "staging",
        "SENTRY_RELEASE": "backend@0123456789abcdef",
        "SENTRY_PSEUDONYM_KEY": SecretStr(""),
        "NOQUITLINGO_EMBEDDED_BACKEND": False,
        "NOQUITLINGO_LOCAL_DATABASE_PATH": "",
        "NOQUITLINGO_LOCAL_PROFILE_ID": "",
    }
    return Settings(_env_file=None, **(values | overrides))
