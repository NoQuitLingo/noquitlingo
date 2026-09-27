"""SQL admission for indexed audiobooks; file names and progress are not grants."""

from sqlalchemy import and_, false, or_, select

from app.models.content.audiobook_orm import AudiobookFeed, AudiobookSubscription
from app.models.content.content_orm import ContentSource, SourceItem
from app.services.content.core.library_entries import active_library_entry_clause


BUILTIN_AUDIOBOOK_SOURCE_ID = "builtin:audiobook:local"
RSS_AUDIOBOOK_SOURCE_ID = "builtin:audiobook:rss"


def indexed_audiobook_access_clause(user_id: str | None):
    """Keep private imported membership distinct from RSS subscription authority.

    Callers join SourceItem/ContentSource and check their readiness separately.
    A device-only progress cursor is not permission to read a same-ID server book.
    """
    if not isinstance(user_id, str) or not user_id.strip():
        return false()
    subscribed = (
        select(AudiobookFeed.id)
        .join(AudiobookSubscription, AudiobookSubscription.feed_id == AudiobookFeed.id)
        .where(
            AudiobookFeed.source_item_id == SourceItem.id,
            AudiobookSubscription.user_id == user_id,
        )
        .correlate_except(AudiobookFeed, AudiobookSubscription)
        .exists()
    )
    return and_(
        ContentSource.source_type == "audiobook",
        SourceItem.item_type == "audiobook_book",
        or_(
            and_(
                ContentSource.source_id == BUILTIN_AUDIOBOOK_SOURCE_ID,
                active_library_entry_clause(user_id),
            ),
            and_(ContentSource.source_id == RSS_AUDIOBOOK_SOURCE_ID, subscribed),
        ),
    )
