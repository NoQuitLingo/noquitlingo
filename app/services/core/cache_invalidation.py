from app.services.core.cache_service import cache_service


REVIEW_STUDY_TIME_CACHE_BUMP_INTERVAL_SECONDS = 45


async def invalidate_statistics(user_id: str) -> None:
    await cache_service.bump_version("stats", user_id)


async def invalidate_content(user_id: str) -> None:
    await cache_service.bump_version("content", user_id)


async def invalidate_review_study_time(user_id: str) -> None:
    await cache_service.bump_version_throttled(
        "review",
        user_id,
        REVIEW_STUDY_TIME_CACHE_BUMP_INTERVAL_SECONDS,
    )


async def invalidate_vocab_review_content(user_id: str) -> None:
    await cache_service.bump_version("vocab", user_id)
    await cache_service.bump_version("review", user_id)
    await cache_service.bump_version("content", user_id)
    await cache_service.bump_version("highlight", user_id)


async def invalidate_vocab_and_review(user_id: str) -> None:
    await cache_service.bump_version("vocab", user_id)
    await cache_service.bump_version("review", user_id)
    await cache_service.bump_version("highlight", user_id)


async def invalidate_vocab_and_content(user_id: str) -> None:
    await cache_service.bump_version("vocab", user_id)
    await cache_service.bump_version("content", user_id)
    await cache_service.bump_version("highlight", user_id)


async def invalidate_lookup_log_write(user_id: str) -> None:
    # A new lookup affects cached examples and may enroll a Reading target.
    await invalidate_vocab_review_content(user_id)


async def invalidate_highlight_state(user_id: str) -> None:
    await cache_service.bump_version("highlight", user_id)
