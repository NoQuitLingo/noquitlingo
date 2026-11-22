"""Reauthenticated, resumable account erasure. Shared content is not owned by
an uploader. Release exact memberships/references before purging personal rows.
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import timedelta
from pathlib import Path
from uuid import uuid4

import sqlalchemy as sa

from app.config import settings
from app.core.datetime_utils import utc_now
from app.db.reading_target_review_v1 import SCHEDULE_OWNERS
from app.db.social_login_v1 import ACCOUNT_TABLES
from app.db.upsert import with_for_update_if_supported
from app.models.ai_tools.cache_orm import (
    ContextExplanationCache,
    GeneratedImage,
    SentenceCollocationCache,
)
from app.models.auth.account_deletion_orm import AccountDeletion
from app.models.auth.user_orm import User
from app.models.content.library_entry_orm import LibraryEntry
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
)
from app.models.learning.podcast_review_orm import PodcastReviewClipAsset
from app.models.core.managed_storage_orm import ManagedObject, ManagedObjectReference
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.core.library_entries import lock_imported_item
from app.services.core.account_write_guard import erasure_authority, mark_account_erased
from app.services.core.auth import verify_password
from app.services.core.social_login import apple_revocation_envelope
from app.services.core.social_providers import revoke_apple
from app.services.core.managed_files import ManagedFiles
from app.services.core.observability import ApplicationError
from app.services.core.preview_diagnostics_service import preview_diagnostics_store

logger = logging.getLogger(__name__)


def deletion_error(code: str, status: int, message: str) -> ApplicationError:
    return ApplicationError(
        code=f"account.deletion.{code}",
        status_code=status,
        safe_message=message,
        headers={"Cache-Control": "private, no-store"},
    )


def _personal_tables(connection):
    inspector = sa.inspect(connection)
    names = set(inspector.get_table_names())
    actual = set()
    for name in names:
        if any(
            c["name"] in {"user_id", "owner_user_id"}
            for c in inspector.get_columns(name)
        ):
            actual.add(name)
    if actual - ACCOUNT_TABLES:
        raise RuntimeError("Unclassified account-owned database tables")
    metadata = sa.MetaData()
    # Reflect dependencies too, to obtain a child-first deletion order.
    metadata.reflect(connection, only=sorted(actual))
    return metadata, actual


class AccountDeletions:
    def __init__(self, sessions):
        self.sessions = sessions
        self._tasks: dict[str, asyncio.Task] = {}

    async def request(
        self,
        *,
        subject: int,
        token_version: int,
        password: str | None,
        request_id: str,
        provider_auth_at: int | None = None,
    ):
        # A repeated exact command is a receipt lookup, not a fresh destructive action.
        async with self.sessions() as db:
            existing = await db.get(AccountDeletion, request_id)
            if existing is not None:
                if existing.subject != subject:
                    raise deletion_error(
                        "conflict", 409, "This deletion request cannot be used."
                    )
            user = await db.get(User, subject)
            if existing is None and (
                user is None
                or not user.is_active
                or user.deleted_at is not None
                or user.token_version != token_version
            ):
                raise deletion_error(
                    "unavailable", 403, "Sign in again before deleting your account."
                )
            if (
                existing is None
                and user.locked_until is not None
                and user.locked_until > utc_now()
            ):
                raise deletion_error(
                    "rate_limited", 429, "Too many attempts. Try again later."
                )
            stored_hash = user.hashed_password if user is not None else ""
            passwordless = user is not None and user.passwordless_provider is not None
        if existing is not None:
            return await self.status(request_id, subject)
        if passwordless and (
            provider_auth_at is None
            or not 0 <= utc_now().timestamp() - provider_auth_at <= 300
        ):
            raise deletion_error(
                "unavailable", 403, "Sign in again before deleting your account."
            )
        if not passwordless and (
            not password
            or len(password) > 128
            or not await asyncio.to_thread(verify_password, password, stored_hash)
        ):
            async with self.sessions() as db:
                await db.execute(
                    sa.update(User)
                    .where(
                        User.id == subject,
                        User.is_active.is_(True),
                        User.hashed_password == stored_hash,
                    )
                    .values(
                        failed_login_attempts=User.failed_login_attempts + 1,
                        locked_until=sa.case(
                            (
                                User.failed_login_attempts >= 4,
                                utc_now() + timedelta(minutes=15),
                            ),
                            else_=User.locked_until,
                        ),
                    )
                )
                await db.commit()
            raise deletion_error("password", 400, "The current password is incorrect.")

        with erasure_authority():
            async with self.sessions() as db:
                # Lock all admins in ID order so two concurrent last-admin deletes
                # cannot both pass. Ordinary account deletion locks only its User.
                admins = list(
                    await db.scalars(
                        with_for_update_if_supported(
                            sa.select(User)
                            .where(User.role == "admin", User.is_active.is_(True))
                            .order_by(User.id),
                            db,
                        )
                    )
                )
                user = await db.scalar(
                    with_for_update_if_supported(
                        sa.select(User)
                        .where(User.id == subject)
                        .execution_options(populate_existing=True),
                        db,
                    )
                )
                if (
                    user is None
                    or not user.is_active
                    or user.deleted_at is not None
                    or user.hashed_password != stored_hash
                    or user.token_version != token_version
                ):
                    raise deletion_error(
                        "unavailable",
                        409,
                        "Your account changed. Sign in and try again.",
                    )
                if user.role == "admin" and len(admins) <= 1:
                    raise deletion_error(
                        "last_admin",
                        409,
                        "Create another administrator before deleting this account.",
                    )
                user.is_active = False
                user.deleted_at = utc_now()
                user.token_version += 1
                db.add(
                    AccountDeletion(
                        request_id=request_id,
                        subject=subject,
                        state="pending",
                        private_paths=[],
                        created_at=utc_now(),
                    )
                )
                await db.commit()
        mark_account_erased(subject)
        from app.api.security.websocket_auth import close_account_websockets

        await close_account_websockets(str(subject))
        self._start(request_id)
        # Fast deletions finish in this request; a disconnect cannot cancel the job.
        try:
            await asyncio.wait_for(asyncio.shield(self._tasks[request_id]), timeout=2)
        except TimeoutError:
            pass
        return await self.status(request_id, subject)

    def _start(self, request_id: str):
        if request_id not in self._tasks:

            async def run():
                try:
                    with erasure_authority():
                        await self._erase(request_id)
                except Exception as exc:
                    # The receipt remains pending. Startup/maintenance retries it;
                    # neither errors nor logs contain credentials or personal paths.
                    logger.error("Account erasure will retry: %s", type(exc).__name__)
                finally:
                    self._tasks.pop(request_id, None)

            self._tasks[request_id] = asyncio.create_task(run())

    async def status(self, request_id: str, subject: int):
        async with self.sessions() as db:
            row = await db.get(AccountDeletion, request_id)
            if row is None or row.subject != subject:
                raise deletion_error(
                    "not_found", 404, "This deletion request was not found."
                )
            state = row.state
        if state != "complete":
            self._start(request_id)
        return {
            "user_id": str(subject),
            "request_id": request_id,
            "status": "complete" if state == "complete" else "pending",
        }

    async def recover(self):
        async with self.sessions() as db:
            for subject in await db.scalars(
                sa.select(User.id).where(User.deleted_at.is_not(None))
            ):
                mark_account_erased(subject)
            ids = list(
                await db.scalars(
                    sa.select(AccountDeletion.request_id).where(
                        AccountDeletion.state != "complete"
                    )
                )
            )
        for request_id in ids:
            self._start(request_id)
        if self._tasks:
            await asyncio.gather(*list(self._tasks.values()))

    async def aclose(self):
        if self._tasks:
            await asyncio.gather(*list(self._tasks.values()))

    async def _erase(self, request_id: str):
        from app.services.core.deployment_runtime import resource_lock

        async with resource_lock("account-deletion", request_id):
            return await self._erase_owned(request_id)

    async def _erase_owned(self, request_id: str):
        # The account was fenced before this worker started. Read revocation
        # authority in a short session; never hold SQL across Apple network I/O.
        async with self.sessions() as db:
            receipt = await db.get(AccountDeletion, request_id)
            envelope = None
            if receipt is not None and receipt.state == "pending":
                user = await db.get(User, receipt.subject)
                if user is not None and user.passwordless_provider == "apple":
                    envelope = await apple_revocation_envelope(db, user.id)
        if envelope:
            try:
                async with asyncio.timeout(12):
                    revoked = await revoke_apple(envelope)
            except TimeoutError:
                revoked = False
            if not revoked:
                logger.warning(
                    "Apple token revocation was unavailable; account erasure will continue"
                )
        async with self.sessions() as db:
            receipt = await db.scalar(
                with_for_update_if_supported(
                    sa.select(AccountDeletion).where(
                        AccountDeletion.request_id == request_id
                    ),
                    db,
                )
            )
            if receipt is None or receipt.state == "complete":
                return
            subject = str(receipt.subject)
            if receipt.state == "pending":
                user = await db.get(User, receipt.subject)
                if user is None or user.deleted_at is None:
                    raise RuntimeError("Missing permanent account fence")
                metadata, actual = await (await db.connection()).run_sync(
                    _personal_tables
                )
                paths = list(receipt.private_paths)
                if user.avatar_key:
                    paths.append(
                        str(settings.home_dir / "avatars" / f"{user.avatar_key}.webp")
                    )
                assets = list(
                    await db.scalars(
                        sa.select(PodcastReviewClipAsset).where(
                            PodcastReviewClipAsset.owner_user_id == subject
                        )
                    )
                )
                for asset in assets:
                    if asset.relative_path:
                        paths.append(
                            str(
                                settings.content_root
                                / "review"
                                / "podcast-clips"
                                / asset.relative_path
                            )
                        )
                refs = list(
                    await db.scalars(
                        sa.select(ManagedObjectReference)
                        .where(
                            sa.or_(
                                sa.and_(
                                    ManagedObjectReference.owner_kind == "user_avatar",
                                    ManagedObjectReference.owner_id == subject,
                                ),
                                sa.and_(
                                    ManagedObjectReference.owner_kind
                                    == "podcast_review_audio",
                                    ManagedObjectReference.owner_id.in_(
                                        [str(a.id) for a in assets]
                                    ),
                                ),
                            )
                        )
                        .order_by(ManagedObjectReference.object_id)
                    )
                )
                item_ids = list(
                    await db.scalars(
                        sa.select(LibraryEntry.source_item_id)
                        .where(
                            LibraryEntry.user_id == subject,
                            LibraryEntry.status == "active",
                        )
                        .order_by(LibraryEntry.source_item_id)
                    )
                )
                # Take every domain lock before any shared byte lock. Withdrawing
                # one book at a time can deadlock another publication that owns a
                # later book but needs bytes already locked by this transaction.
                for item_id in item_ids:
                    await lock_imported_item(db, item_id)
                image_ids = list(
                    await db.scalars(
                        with_for_update_if_supported(
                            sa.select(GeneratedImage.id).order_by(GeneratedImage.id),
                            db,
                        )
                    )
                )
                image_refs = list(
                    await db.scalars(
                        sa.select(ManagedObjectReference).where(
                            ManagedObjectReference.owner_kind == "generated_image",
                            ManagedObjectReference.owner_id.in_(
                                [str(image_id) for image_id in image_ids]
                            ),
                        )
                    )
                )
                object_ids = {ref.object_id for ref in refs + image_refs}
                object_ids.update(
                    await db.scalars(
                        sa.select(ContentPublicationResource.object_id)
                        .join(
                            ContentPublication,
                            ContentPublication.id
                            == ContentPublicationResource.publication_id,
                        )
                        .where(
                            ContentPublication.source_item_id.in_(item_ids),
                            ContentPublication.state == "active",
                        )
                    )
                )
                await db.execute(
                    with_for_update_if_supported(
                        sa.select(ManagedObject.id)
                        .where(ManagedObject.id.in_(object_ids))
                        .order_by(ManagedObject.id),
                        db,
                    )
                )
                for ref in refs:
                    await ManagedFiles.detach(
                        db,
                        ref.object_id,
                        owner_kind=ref.owner_kind,
                        owner_id=ref.owner_id,
                        role=ref.role,
                    )
                for item_id in item_ids:
                    await withdraw_content_entry(db, item_id=item_id, user_id=subject)
                schedules = set()
                for name in SCHEDULE_OWNERS:
                    table = metadata.tables.get(name)
                    if table is not None:
                        schedules.update(
                            await db.scalars(
                                sa.select(table.c.schedule_id).where(
                                    table.c.user_id == subject
                                )
                            )
                        )
                for table in reversed(metadata.sorted_tables):
                    if table.name in actual:
                        owner = (
                            table.c.owner_user_id
                            if table.name == "podcast_review_clip_assets"
                            else table.c.user_id
                        )
                        # Account credentials use integer foreign keys; learning
                        # tables also accept string identities for local profiles.
                        owner_subject = (
                            int(subject)
                            if isinstance(owner.type, sa.Integer)
                            else subject
                        )
                        await db.execute(sa.delete(table).where(owner == owner_subject))
                # Retain anonymized spend/uncertain external work, removing only
                # its account mapping. Settlement does not require this mapping.
                if await db.run_sync(
                    lambda session: sa.inspect(session.connection()).has_table(
                        "usage_accounts"
                    )
                ):
                    from app.models.usage.orm import UsageAccount

                    await db.execute(
                        sa.delete(UsageAccount).where(
                            UsageAccount.account_key == subject
                        )
                    )
                # Do not erase a malformed cross-account schedule shared with a
                # surviving item. Such a schedule is not exclusively this account's.
                for schedule_id in schedules:
                    used = False
                    for name in SCHEDULE_OWNERS:
                        table = metadata.tables.get(name)
                        if table is not None and await db.scalar(
                            sa.select(table.c.id)
                            .where(table.c.schedule_id == schedule_id)
                            .limit(1)
                        ):
                            used = True
                    if not used:
                        await db.execute(
                            sa.text("DELETE FROM review_schedules WHERE id = :id"),
                            {"id": schedule_id},
                        )
                # Plain-text imports carry private ownership inside JSON, unlike
                # canonical uploaded books. Preserve metadata identity but erase text.
                private_ids = list(
                    await db.scalars(
                        sa.select(SourceItem.id).where(
                            SourceItem.detail_json["owner_user_id"].as_string()
                            == subject,
                            SourceItem.detail_json["source_format"].as_string()
                            == "plain_text",
                        )
                    )
                )
                if private_ids:
                    await db.execute(
                        sa.delete(SourceItemUnit).where(
                            SourceItemUnit.source_item_id.in_(private_ids)
                        )
                    )
                    await db.execute(
                        sa.update(SourceItem)
                        .where(SourceItem.id.in_(private_ids))
                        .values(
                            title="Deleted content",
                            summary=None,
                            detail_json={},
                            resources_json={},
                            capabilities_json={},
                            checksum=None,
                            size_bytes=None,
                            status="deleted",
                        )
                    )
                # Legacy caches have no author attribution. They are rebuildable,
                # not learning records: conservatively clear text-derived copies.
                for ref in image_refs:
                    await ManagedFiles.detach(
                        db,
                        ref.object_id,
                        owner_kind=ref.owner_kind,
                        owner_id=ref.owner_id,
                        role=ref.role,
                    )
                for model in (ContextExplanationCache, SentenceCollocationCache):
                    await db.execute(sa.delete(model))
                # Delete exactly the cache snapshot whose references were released.
                # A different account may have published a new image meanwhile.
                await db.execute(
                    sa.delete(GeneratedImage).where(GeneratedImage.id.in_(image_ids))
                )
                user.email = f"deleted-{uuid4().hex}@deleted.invalid"
                user.hashed_password = "!deleted"
                user.username = user.avatar_key = user.avatar_object_id = None
                user.role = "user"
                user.failed_login_attempts = 0
                user.locked_until = user.last_login_at = None
                user.is_verified = False
                user.email_verification_nonce = user.email_verification_digest = None
                user.email_verification_expires_at = None
                user.email_verification_last_sent_at = None
                user.email_verification_window_started_at = None
                user.email_verification_retry_at = None
                user.email_verification_attempts = (
                    user.email_verification_send_count
                ) = user.email_verification_send_attempts = (
                    user.email_verification_failures
                ) = 0
                receipt.private_paths = paths
                receipt.state = "files"
                await db.commit()
            subject_number, private_paths = receipt.subject, list(receipt.private_paths)
        # File I/O has no open SQL transaction and can be retried after restart.
        await asyncio.to_thread(self._erase_files, subject_number, private_paths)
        async with self.sessions() as db:
            await db.execute(
                sa.update(AccountDeletion)
                .where(AccountDeletion.request_id == request_id)
                .values(state="complete", private_paths=[])
            )
            await db.commit()

    @staticmethod
    def _erase_files(subject: int, paths: list[str]):
        preview_diagnostics_store.erase_user(subject)
        roots = [
            (settings.home_dir / "avatars").resolve(),
            (settings.content_root / "review" / "podcast-clips").resolve(),
        ]
        for raw in paths:
            path = Path(raw)
            resolved = path.resolve()
            if not any(resolved.is_relative_to(root) for root in roots) or any(
                part.is_symlink() or getattr(part, "is_junction", lambda: False)()
                for part in (path, *path.parents)
            ):
                raise RuntimeError("Invalid private cleanup path")
            path.unlink(missing_ok=True)
        staging = (
            Path(settings.TRANSCRIPTION_STAGING_DIR)
            if settings.TRANSCRIPTION_STAGING_DIR.strip()
            else settings.home_dir / "transcription_uploads"
        )
        if any(
            part.is_symlink() or getattr(part, "is_junction", lambda: False)()
            for part in (staging, *staging.parents)
        ):
            raise RuntimeError("Invalid staging directory")
        if staging.exists():
            for sidecar in staging.glob("*.json"):
                if sidecar.is_symlink():
                    continue
                data = json.loads(sidecar.read_text(encoding="utf-8"))
                if str(data.get("user_id")) == str(subject):
                    filename = str(data.get("filename") or "")
                    if (
                        Path(filename).name != filename
                        or Path(filename).stem != sidecar.stem
                    ):
                        raise RuntimeError("Invalid staging receipt")
                    (staging / filename).unlink(missing_ok=True)
                    sidecar.unlink(missing_ok=True)
