"""Stable worker errors that are safe to expose across the wire."""

from dataclasses import dataclass


@dataclass(eq=False)
class WorkerRequestError(Exception):
    status_code: int
    code: str
    message: str
    retry_after_seconds: int | None = None

    def __str__(self) -> str:
        return self.message


def invalid_request(message: str) -> WorkerRequestError:
    return WorkerRequestError(422, "invalid_request", message)


def unsupported_capability(message: str) -> WorkerRequestError:
    return WorkerRequestError(422, "unsupported_capability", message)


def provider_unavailable(message: str) -> WorkerRequestError:
    return WorkerRequestError(503, "provider_unavailable", message)
