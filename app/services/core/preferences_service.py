from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.core.preferences_orm import UserPreference
from app.models.core.preferences_schemas import (
    DEPRECATED_SYNCED_PREFERENCE_KEYS,
    SYNCABLE_PREFERENCE_DEFAULTS,
    UserPreferencesRead,
    UserPreferencesUpdate,
    normalize_preferences_patch,
)


class PreferencesService:
    async def get_or_create(
        self,
        db: AsyncSession,
        user_id: str,
        namespace: str = "default",
    ) -> UserPreference:
        row = await db.scalar(
            select(UserPreference).where(
                UserPreference.user_id == user_id,
                UserPreference.namespace == namespace,
            )
        )
        if row is not None:
            return row

        row = UserPreference(user_id=user_id, namespace=namespace)
        db.add(row)
        try:
            await db.commit()
        except IntegrityError:
            await db.rollback()
            row = await db.scalar(
                select(UserPreference).where(
                    UserPreference.user_id == user_id,
                    UserPreference.namespace == namespace,
                )
            )
            if row is not None:
                return row
            raise
        await db.refresh(row)
        return row

    def to_read(self, row: UserPreference) -> UserPreferencesRead:
        stored_preferences = {
            key: value
            for key, value in dict(row.preferences_json or {}).items()
            if key in SYNCABLE_PREFERENCE_DEFAULTS
        }
        field_updated_at = {
            key: value
            for key, value in dict(row.field_updated_at_json or {}).items()
            if key in SYNCABLE_PREFERENCE_DEFAULTS
        }
        for key in DEPRECATED_SYNCED_PREFERENCE_KEYS:
            stored_preferences.pop(key, None)
            field_updated_at.pop(key, None)
        return UserPreferencesRead(
            schema_version=row.schema_version,
            revision=row.revision,
            preferences={**SYNCABLE_PREFERENCE_DEFAULTS, **stored_preferences},
            field_updated_at=field_updated_at,
            updated_at=row.updated_at,
        )

    async def read(self, db: AsyncSession, user_id: str) -> UserPreferencesRead:
        return self.to_read(await self.get_or_create(db, user_id))

    async def update(
        self,
        db: AsyncSession,
        user_id: str,
        payload: UserPreferencesUpdate,
    ) -> UserPreferencesRead:
        # Initial empty-row creation has its own idempotent owner. All actual
        # preference effects below share the operation receipt transaction.
        await self.get_or_create(db, user_id)
        row = await db.scalar(
            select(UserPreference)
            .where(
                UserPreference.user_id == user_id, UserPreference.namespace == "default"
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        receipt = None
        if payload.operation_id:
            from app.services.core.local_command_receipts import claim_local_command

            receipt, fresh = await claim_local_command(
                db,
                user_id=user_id,
                operation_id=payload.operation_id,
                domain="preferences",
                payload=payload.model_dump(mode="json"),
            )
            if not fresh:
                return UserPreferencesRead.model_validate(receipt.result)
        changes = normalize_preferences_patch(payload.changes)
        if not changes:
            result = self.to_read(row)
            if receipt is not None:
                receipt.result = result.model_dump(mode="json")
                await db.commit()
            return result

        now = utc_now().isoformat()
        current = {
            key: value
            for key, value in dict(row.preferences_json or {}).items()
            if key in SYNCABLE_PREFERENCE_DEFAULTS
        }
        field_updated_at = {
            key: value
            for key, value in dict(row.field_updated_at_json or {}).items()
            if key in SYNCABLE_PREFERENCE_DEFAULTS
        }
        for key in DEPRECATED_SYNCED_PREFERENCE_KEYS:
            current.pop(key, None)
            field_updated_at.pop(key, None)
        for key, value in changes.items():
            current[key] = value
            field_updated_at[key] = now
        row.preferences_json = current
        row.field_updated_at_json = field_updated_at
        row.revision = int(row.revision or 0) + 1
        row.updated_at = utc_now()
        result = self.to_read(row)
        if receipt is not None:
            receipt.result = result.model_dump(mode="json")
        await db.commit()
        return result


preferences_service = PreferencesService()
