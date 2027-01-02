"""Safe application errors shared by upload intake and admission."""

from typing import Any


class ContentUploadModuleError(RuntimeError):
    def __init__(
        self,
        *,
        code: str,
        status_code: int,
        safe_message: str,
        retryable: bool = False,
        retry_after: int | None = None,
        safe_params: dict[str, Any] | None = None,
    ) -> None:
        self.code = code
        self.status_code = status_code
        self.safe_message = safe_message
        self.retryable = retryable
        self.retry_after = retry_after
        self.safe_params = dict(safe_params or {})
        super().__init__(code)
