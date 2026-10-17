"""Fence already-admitted SQL writers when a registered account is erased.

Jobs inherit the authenticated task's context. This covers ownerless derived
caches too; database owner triggers separately protect replay/recovery writers.
"""

from contextlib import contextmanager
from contextvars import ContextVar

from sqlalchemy import event, text
from sqlalchemy.orm import Session

from app.services.core.observability import ApplicationError

erased_subjects: set[tuple[str, int]] = set()


def mark_account_erased(subject: int) -> None:
    from app.config import settings

    erased_subjects.add((str(settings.USER_HOME.resolve()), subject))


def is_erased_subject(subject: str | int) -> bool:
    from app.config import settings

    return (
        str(subject).isdigit()
        and (str(settings.USER_HOME.resolve()), int(subject)) in erased_subjects
    )


account_write_subject: ContextVar[int | None] = ContextVar(
    "account_write_subject", default=None
)


def account_deleted_error() -> ApplicationError:
    return ApplicationError(
        code="auth.account_deleted",
        status_code=403,
        safe_message="This account has been permanently deleted.",
        headers={"Cache-Control": "private, no-store"},
    )


@contextmanager
def erasure_authority():
    token = account_write_subject.set(None)
    try:
        yield
    finally:
        account_write_subject.reset(token)


@event.listens_for(Session, "before_commit")
def _reject_retired_writer(session):
    subject = account_write_subject.get()
    if subject is None:
        return
    connection = session.connection()
    suffix = " FOR SHARE" if connection.dialect.name == "postgresql" else ""
    row = connection.execute(
        text("SELECT deleted_at FROM users WHERE id = :id" + suffix), {"id": subject}
    ).first()
    if row is not None and row[0] is not None:
        raise account_deleted_error()


class AccountWriteContextMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        token = account_write_subject.set(None)
        try:
            await self.app(scope, receive, send)
        finally:
            account_write_subject.reset(token)
